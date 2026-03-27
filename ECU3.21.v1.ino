#include <Arduino.h>
#include <ctype.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// Direct-USB stand firmware for the Electron control app.
// GUI <-> ECU protocol: newline-delimited JSON on USB serial.
// DAQ input: CSV on Serial1 at 460800.
//
// If you are using the Arduino Due native USB port instead of the programming
// port, change HOST_PORT from Serial to SerialUSB.

static constexpr uint32_t HOST_BAUD = 460800;
static constexpr uint32_t DAQ_BAUD = 460800;
static constexpr uint16_t TELEMETRY_PERIOD_MS = 10;

#define HOST_PORT Serial
#define DAQ_PORT Serial1

static constexpr uint8_t RELAY_COUNT = 8;
static constexpr uint8_t RELAY_PINS[RELAY_COUNT] = {2, 3, 4, 5, 6, 7, 8, 9};
static constexpr bool RELAY_ACTIVE_LOW = true;

// DAQ CSV format:
// t_ms,lc_N,p1_v,p2_v,p3_v,p4_v,p5_v,p6_v,p7_v,p8_v,p9_v,tc1_C,tc2_C,tc3_C,tc4_C
static constexpr uint8_t DAQ_EXPECTED_FIELDS = 15;
static constexpr uint8_t DAQ_PRESSURE_COUNT = 9;
static constexpr uint8_t DAQ_TC_COUNT = 4;
static constexpr uint16_t DAQ_LINE_MAX = 240;
static constexpr float LEGACY_PRESSURE_FULL_SCALE_BAR = 25.0f;
static constexpr float LEGACY_PRESSURE_FULL_SCALE_V = 3.3f;

struct DaqSample {
  bool valid;
  uint32_t receivedAtMs;
  float lcN;
  float pV[DAQ_PRESSURE_COUNT];
  float tcC[DAQ_TC_COUNT];
};

static bool relayCoil[RELAY_COUNT] = {false};
static bool manual_mode = false;
static bool abort_latched = false;
static bool armed = false;
static int seq_state = 0; // 0=safe, 1=armed-ready, 2=autoseq-running

static String hostRxLine;
static char daqLine[DAQ_LINE_MAX];
static uint16_t daqLineLen = 0;
static DaqSample latestDaq = {};
static uint32_t lastTelemetryMs = 0;

static inline float clampNonNegative(float x) {
  return x < 0.0f ? 0.0f : x;
}

static inline float pressureFromVolt(float v) {
  if (!isfinite(v) || v <= 0.0f) return 0.0f;
  return clampNonNegative((v / LEGACY_PRESSURE_FULL_SCALE_V) * LEGACY_PRESSURE_FULL_SCALE_BAR);
}

static bool isCriticalChannel(uint8_t channel) {
  return channel == 1 || channel == 2 || channel == 5 || channel == 6;
}

static bool parseFiniteNumber(const char *token, float &out) {
  if (!token || token[0] == '\0') return false;
  if (strcmp(token, "NaN") == 0 || strcmp(token, "nan") == 0) {
    out = 0.0f;
    return true;
  }

  char *end = nullptr;
  const double value = strtod(token, &end);
  if (end == token || *end != '\0' || !isfinite(value)) return false;
  out = (float)value;
  return true;
}

static void resetDaqSample(DaqSample &sample) {
  sample.valid = false;
  sample.receivedAtMs = 0;
  sample.lcN = 0.0f;
  for (uint8_t i = 0; i < DAQ_PRESSURE_COUNT; i++) sample.pV[i] = 0.0f;
  for (uint8_t i = 0; i < DAQ_TC_COUNT; i++) sample.tcC[i] = 0.0f;
}

static bool parseDaqLine(char *line, DaqSample &out) {
  if (!line) return false;
  if (strncmp(line, "t_ms", 4) == 0) return false;

  float values[DAQ_EXPECTED_FIELDS];
  uint8_t valueCount = 0;

  char *save = nullptr;
  char *tok = strtok_r(line, ",", &save);
  while (tok && valueCount < DAQ_EXPECTED_FIELDS) {
    float v = 0.0f;
    if (!parseFiniteNumber(tok, v)) return false;
    values[valueCount++] = v;
    tok = strtok_r(nullptr, ",", &save);
  }

  if (valueCount != DAQ_EXPECTED_FIELDS) return false;

  out.valid = true;
  out.receivedAtMs = millis();
  out.lcN = values[1];
  for (uint8_t i = 0; i < DAQ_PRESSURE_COUNT; i++) out.pV[i] = values[2 + i];
  for (uint8_t i = 0; i < DAQ_TC_COUNT; i++) out.tcC[i] = values[11 + i];
  return true;
}

static void pumpDaqSerial() {
  while (DAQ_PORT.available() > 0) {
    const char c = (char)DAQ_PORT.read();
    if (c == '\r') continue;

    if (c == '\n') {
      daqLine[daqLineLen] = '\0';
      if (daqLineLen > 0) {
        DaqSample parsed = {};
        if (parseDaqLine(daqLine, parsed)) {
          latestDaq = parsed;
        }
      }
      daqLineLen = 0;
      continue;
    }

    if (daqLineLen < (DAQ_LINE_MAX - 1)) {
      daqLine[daqLineLen++] = c;
    } else {
      daqLineLen = 0;
    }
  }
}

static bool extractIntField(const String &line, const char *key, int &out) {
  String pattern = "\"";
  pattern += key;
  pattern += "\"";

  const int keyPos = line.indexOf(pattern);
  if (keyPos < 0) return false;

  const int colonPos = line.indexOf(':', keyPos + (int)pattern.length());
  if (colonPos < 0) return false;

  int i = colonPos + 1;
  while (i < (int)line.length() && isspace((unsigned char)line[i])) i++;
  if (i >= (int)line.length()) return false;

  bool negative = false;
  if (line[i] == '-') {
    negative = true;
    i++;
  }

  const int start = i;
  while (i < (int)line.length() && isdigit((unsigned char)line[i])) i++;
  if (i == start) return false;

  long v = line.substring(start, i).toInt();
  out = negative ? -(int)v : (int)v;
  return true;
}

static bool extractCmd(const String &line, String &cmd) {
  const int cmdKey = line.indexOf("\"cmd\"");
  if (cmdKey < 0) return false;

  const int colonPos = line.indexOf(':', cmdKey);
  if (colonPos < 0) return false;

  const int firstQuote = line.indexOf('"', colonPos + 1);
  if (firstQuote < 0) return false;

  const int secondQuote = line.indexOf('"', firstQuote + 1);
  if (secondQuote < 0) return false;

  cmd = line.substring(firstQuote + 1, secondQuote);
  cmd.trim();
  return cmd.length() > 0;
}

static void emitOk(const char *cmd) {
  HOST_PORT.print("{\"type\":\"OK\",\"cmd\":\"");
  HOST_PORT.print(cmd);
  HOST_PORT.println("\"}");
}

static void emitError(const char *code, const char *msg) {
  HOST_PORT.print("{\"type\":\"ERR\",\"code\":\"");
  HOST_PORT.print(code);
  HOST_PORT.print("\",\"msg\":\"");
  HOST_PORT.print(msg);
  HOST_PORT.println("\"}");
}

static void applyRelayPin(uint8_t channel, bool coilEnergized) {
  if (channel < 1 || channel > RELAY_COUNT) return;

  const uint8_t pin = RELAY_PINS[channel - 1];
  if (RELAY_ACTIVE_LOW) {
    digitalWrite(pin, coilEnergized ? LOW : HIGH);
  } else {
    digitalWrite(pin, coilEnergized ? HIGH : LOW);
  }
}

static void setRelayCoil(uint8_t channel, bool coilEnergized) {
  if (channel < 1 || channel > RELAY_COUNT) return;
  relayCoil[channel - 1] = coilEnergized;
  applyRelayPin(channel, coilEnergized);
}

static void allRelaysOff() {
  for (uint8_t ch = 1; ch <= RELAY_COUNT; ch++) {
    setRelayCoil(ch, false);
  }
}

static void enterSafeState(bool keepAbortLatched) {
  allRelaysOff();
  manual_mode = false;
  armed = false;
  seq_state = 0;
  if (!keepAbortLatched) abort_latched = false;
}

static void doAbort() {
  abort_latched = true;
  enterSafeState(true);
}

static bool canSetRelay(uint8_t channel) {
  if (abort_latched) return false;

  if (isCriticalChannel(channel)) {
    return armed || seq_state == 2;
  }

  if (manual_mode) return true;
  if (armed || seq_state == 2) return true;
  return false;
}

static void sendTelemetry() {
  float pV[DAQ_PRESSURE_COUNT] = {0};
  float tcC[DAQ_TC_COUNT] = {0};
  float l1 = 0.0f;

  if (latestDaq.valid) {
    l1 = latestDaq.lcN;
    for (uint8_t i = 0; i < DAQ_PRESSURE_COUNT; i++) pV[i] = latestDaq.pV[i];
    for (uint8_t i = 0; i < DAQ_TC_COUNT; i++) tcC[i] = latestDaq.tcC[i];
  }

  const float p1 = pressureFromVolt(pV[0]);
  const float p2 = pressureFromVolt(pV[1]);
  const float p3 = pressureFromVolt(pV[2]);
  const float p4 = pressureFromVolt(pV[3]);
  const float p5 = pressureFromVolt(pV[4]);
  const float p6 = pressureFromVolt(pV[5]);
  const float p7 = pressureFromVolt(pV[6]);
  const float dp1 = pressureFromVolt(pV[2]);
  const float dp2 = pressureFromVolt(pV[3]);

  HOST_PORT.print('{');
  HOST_PORT.print("\"p1\":"); HOST_PORT.print(p1, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"p2\":"); HOST_PORT.print(p2, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"p3\":"); HOST_PORT.print(p3, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"p4\":"); HOST_PORT.print(p4, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"p5\":"); HOST_PORT.print(p5, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"p6\":"); HOST_PORT.print(p6, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"p7\":"); HOST_PORT.print(p7, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"dp1\":"); HOST_PORT.print(dp1, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"dp2\":"); HOST_PORT.print(dp2, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"t1\":"); HOST_PORT.print(tcC[0], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"t2\":"); HOST_PORT.print(tcC[1], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"t3\":"); HOST_PORT.print(tcC[2], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"t4\":"); HOST_PORT.print(tcC[3], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"l1\":"); HOST_PORT.print(l1, 3); HOST_PORT.print(',');
  HOST_PORT.print("\"p1_v\":"); HOST_PORT.print(pV[0], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p2_v\":"); HOST_PORT.print(pV[1], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p3_v\":"); HOST_PORT.print(pV[2], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p4_v\":"); HOST_PORT.print(pV[3], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p5_v\":"); HOST_PORT.print(pV[4], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p6_v\":"); HOST_PORT.print(pV[5], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p7_v\":"); HOST_PORT.print(pV[6], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p8_v\":"); HOST_PORT.print(pV[7], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"p9_v\":"); HOST_PORT.print(pV[8], 4); HOST_PORT.print(',');
  HOST_PORT.print("\"tc1_C\":"); HOST_PORT.print(tcC[0], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"tc2_C\":"); HOST_PORT.print(tcC[1], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"tc3_C\":"); HOST_PORT.print(tcC[2], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"tc4_C\":"); HOST_PORT.print(tcC[3], 2); HOST_PORT.print(',');
  HOST_PORT.print("\"manual_mode\":"); HOST_PORT.print(manual_mode ? 1 : 0); HOST_PORT.print(',');
  HOST_PORT.print("\"abort\":"); HOST_PORT.print(abort_latched ? 1 : 0); HOST_PORT.print(',');
  HOST_PORT.print("\"armed\":"); HOST_PORT.print(armed ? 1 : 0); HOST_PORT.print(',');
  HOST_PORT.print("\"seq_state\":"); HOST_PORT.print(seq_state);
  HOST_PORT.println('}');
}

static void handleCommandLine(const String &lineIn) {
  String line = lineIn;
  line.trim();
  if (line.length() == 0) return;

  if (line.equalsIgnoreCase("PING")) {
    emitOk("PING");
    return;
  }

  if (line.equalsIgnoreCase("STATUS")) {
    sendTelemetry();
    return;
  }

  String cmd;
  if (!extractCmd(line, cmd)) {
    emitError("BAD_PACKET", "missing cmd");
    return;
  }

  if (cmd == "SET_RELAY") {
    int ch = 0;
    int val = 0;
    if (!extractIntField(line, "ch", ch) || !extractIntField(line, "val", val)) {
      emitError("BAD_ARGS", "SET_RELAY requires ch,val");
      return;
    }
    if (ch < 1 || ch > RELAY_COUNT) {
      emitError("RANGE", "channel out of range");
      return;
    }

    const bool coilOn = (val != 0);
    if (coilOn && !canSetRelay((uint8_t)ch)) {
      emitError("SAFETY", "relay command blocked by state");
      return;
    }

    setRelayCoil((uint8_t)ch, coilOn);
    emitOk("SET_RELAY");
    return;
  }

  if (cmd == "ARM") {
    if (abort_latched) {
      emitError("SAFETY", "abort latched");
      return;
    }
    manual_mode = false;
    armed = true;
    seq_state = 1;
    emitOk("ARM");
    return;
  }

  if (cmd == "DISARM") {
    enterSafeState(abort_latched);
    emitOk("DISARM");
    return;
  }

  if (cmd == "ABORT") {
    doAbort();
    emitOk("ABORT");
    return;
  }

  if (cmd == "SEQ_START") {
    if (abort_latched || manual_mode || !armed) {
      emitError("SAFETY", "SEQ_START requires armed and non-abort");
      return;
    }
    seq_state = 2;
    emitOk("SEQ_START");
    return;
  }

  if (cmd == "SEQ_STOP") {
    if (seq_state == 2) seq_state = armed ? 1 : 0;
    emitOk("SEQ_STOP");
    return;
  }

  if (cmd == "SET_MANUAL") {
    int val = 0;
    if (!extractIntField(line, "val", val)) {
      emitError("BAD_ARGS", "SET_MANUAL requires val");
      return;
    }
    if (abort_latched && val != 0) {
      emitError("SAFETY", "abort latched");
      return;
    }

    if (val != 0) {
      manual_mode = true;
      armed = false;
      seq_state = 0;
    } else {
      manual_mode = false;
      if (!armed) seq_state = 0;
    }

    emitOk("SET_MANUAL");
    return;
  }

  if (cmd == "CLEAR_ABORT") {
    abort_latched = false;
    emitOk("CLEAR_ABORT");
    return;
  }

  if (cmd == "PING") {
    emitOk("PING");
    return;
  }

  emitError("UNKNOWN_CMD", "unsupported cmd");
}

static void pollHostCommands() {
  while (HOST_PORT.available() > 0) {
    const char c = (char)HOST_PORT.read();
    if (c == '\r') continue;

    if (c == '\n') {
      handleCommandLine(hostRxLine);
      hostRxLine = "";
    } else if (hostRxLine.length() < 256) {
      hostRxLine += c;
    } else {
      hostRxLine = "";
    }
  }
}

void setup() {
  HOST_PORT.begin(HOST_BAUD);
  DAQ_PORT.begin(DAQ_BAUD);

  for (uint8_t i = 0; i < RELAY_COUNT; i++) {
    pinMode(RELAY_PINS[i], OUTPUT);
  }

  resetDaqSample(latestDaq);
  enterSafeState(false);
  lastTelemetryMs = millis();
}

void loop() {
  pollHostCommands();
  pumpDaqSerial();

  const uint32_t now = millis();
  if ((uint32_t)(now - lastTelemetryMs) >= TELEMETRY_PERIOD_MS) {
    lastTelemetryMs = now;
    sendTelemetry();
  }
}
