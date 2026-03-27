#include <Arduino.h>

// ================== CONFIG ==================
static constexpr uint32_t USB_BAUD = 115200;

// Relay board A pins: D2..D9
static constexpr uint8_t RELAY_A_PINS[8] = {2, 3, 4, 5, 6, 7, 8, 9};

// Optional relay board B support (e.g., on Mega). Keep disabled by default.
#define ENABLE_BOARD_B 0
#if ENABLE_BOARD_B
static constexpr uint8_t RELAY_B_PINS[8] = {22, 23, 24, 25, 26, 27, 28, 29};
#endif

// Most relay modules are active-low: LOW=ON
static constexpr bool RELAY_ACTIVE_LOW = true;

// If true, ABORT latches and blocks outputs until CLEAR_ABORT.
static constexpr bool ABORT_LATCH_ENABLED = false;

// ================== STATE ==================
enum StandMode {
  MODE_SAFE = 0,
  MODE_MANUAL = 1,
  MODE_ARM = 2,
  MODE_AUTOSEQ_RUNNING = 3,
  MODE_ABORTED_SAFE = 4
};

static StandMode stand_mode = MODE_SAFE;
static bool abort_latched = false;
static uint8_t mask_a = 0x00;
static uint8_t mask_b = 0x00;
static String line_buf;

// ================== HELPERS ==================
static const char* modeToStr(StandMode mode) {
  switch (mode) {
    case MODE_SAFE: return "SAFE";
    case MODE_MANUAL: return "MANUAL";
    case MODE_ARM: return "ARM";
    case MODE_AUTOSEQ_RUNNING: return "AUTOSEQ_RUNNING";
    case MODE_ABORTED_SAFE: return "ABORTED_SAFE";
    default: return "SAFE";
  }
}

static bool parseMode(const String& token, StandMode& outMode) {
  if (token.equalsIgnoreCase("SAFE")) { outMode = MODE_SAFE; return true; }
  if (token.equalsIgnoreCase("MANUAL")) { outMode = MODE_MANUAL; return true; }
  if (token.equalsIgnoreCase("ARM")) { outMode = MODE_ARM; return true; }
  if (token.equalsIgnoreCase("AUTOSEQ") || token.equalsIgnoreCase("AUTOSEQ_RUNNING")) {
    outMode = MODE_AUTOSEQ_RUNNING;
    return true;
  }
  if (token.equalsIgnoreCase("ABORTED_SAFE")) { outMode = MODE_ABORTED_SAFE; return true; }
  return false;
}

static void writeRelayPin(uint8_t pin, bool energized) {
  if (RELAY_ACTIVE_LOW) digitalWrite(pin, energized ? LOW : HIGH);
  else                  digitalWrite(pin, energized ? HIGH : LOW);
}

static bool boardAvailable(char boardId) {
  if (boardId == 'A' || boardId == 'a') return true;
#if ENABLE_BOARD_B
  if (boardId == 'B' || boardId == 'b') return true;
#endif
  return false;
}

static bool applyMask(char boardId, uint8_t mask) {
  if (!boardAvailable(boardId)) return false;

  if (boardId == 'A' || boardId == 'a') {
    mask_a = mask;
    for (uint8_t i = 0; i < 8; i++) {
      bool on = ((mask >> i) & 0x01) != 0;
      writeRelayPin(RELAY_A_PINS[i], on);
    }
    return true;
  }

#if ENABLE_BOARD_B
  if (boardId == 'B' || boardId == 'b') {
    mask_b = mask;
    for (uint8_t i = 0; i < 8; i++) {
      bool on = ((mask >> i) & 0x01) != 0;
      writeRelayPin(RELAY_B_PINS[i], on);
    }
    return true;
  }
#endif

  return false;
}

static bool setRelay(char boardId, uint8_t channel1to8, bool on) {
  if (channel1to8 < 1 || channel1to8 > 8) return false;
  if (!boardAvailable(boardId)) return false;

  uint8_t bit = (uint8_t)(1u << (channel1to8 - 1));
  if (boardId == 'A' || boardId == 'a') {
    if (on) mask_a |= bit;
    else    mask_a &= (uint8_t)~bit;
    return applyMask('A', mask_a);
  }

#if ENABLE_BOARD_B
  if (boardId == 'B' || boardId == 'b') {
    if (on) mask_b |= bit;
    else    mask_b &= (uint8_t)~bit;
    return applyMask('B', mask_b);
  }
#endif

  return false;
}

static uint8_t parseHexOrDecMask(String s) {
  s.trim();
  s.toLowerCase();
  if (s.startsWith("0x")) return (uint8_t)strtoul(s.c_str(), nullptr, 16);
  return (uint8_t)strtoul(s.c_str(), nullptr, 10);
}

static bool getTokenValue(const String& line, const String& key, String& outValue) {
  String findKey = key + "=";
  int idx = line.indexOf(findKey);
  if (idx < 0) return false;
  int start = idx + findKey.length();
  int end = line.indexOf(' ', start);
  if (end < 0) end = line.length();
  outValue = line.substring(start, end);
  outValue.trim();
  return outValue.length() > 0;
}

static void emitState() {
  Serial.print("STATE mode=");
  Serial.print(modeToStr(stand_mode));
  Serial.print(" abort=");
  Serial.print(abort_latched ? 1 : 0);
  Serial.print(" maskA=0x");
  if (mask_a < 16) Serial.print('0');
  Serial.print(mask_a, HEX);
  Serial.print(" maskB=0x");
  if (mask_b < 16) Serial.print('0');
  Serial.print(mask_b, HEX);
  Serial.print(" ts=");
  Serial.println(millis());
}

static void emitEvent(const char* type, const char* msg) {
  Serial.print("EVT type=");
  Serial.print(type);
  Serial.print(" msg=");
  Serial.print(msg);
  Serial.print(" ts=");
  Serial.println(millis());
}

static void forceSafeOutputs() {
  applyMask('A', 0x00);
#if ENABLE_BOARD_B
  applyMask('B', 0x00);
#endif
}

static void setStandMode(StandMode mode) {
  stand_mode = mode;
  emitEvent("MODE_CHANGE", modeToStr(mode));
}

static void doAbort() {
  forceSafeOutputs();
  if (ABORT_LATCH_ENABLED) {
    abort_latched = true;
    setStandMode(MODE_ABORTED_SAFE);
  } else {
    abort_latched = false;
    setStandMode(MODE_SAFE);
  }
  emitEvent("ABORT", "safe_outputs_applied");
}

static void clearAbort() {
  abort_latched = false;
  if (stand_mode == MODE_ABORTED_SAFE) {
    setStandMode(MODE_SAFE);
  }
  emitEvent("CLEAR_ABORT", "ok");
}

// ================== COMMAND HANDLING ==================
static void replyOk(const String& label) {
  Serial.print("OK ");
  Serial.println(label);
}

static void replyErr(const String& code, const String& msg) {
  Serial.print("ERR code=");
  Serial.print(code);
  Serial.print(" msg=");
  Serial.println(msg);
}

static void handleLegacyCommand(const String& line) {
  String s = line;
  s.trim();

  if (s.equalsIgnoreCase("status")) {
    emitState();
    return;
  }

  if (s.equalsIgnoreCase("abort")) {
    doAbort();
    replyOk("abort");
    emitState();
    return;
  }

  if (s.equalsIgnoreCase("clear") || s.equalsIgnoreCase("clear_abort")) {
    clearAbort();
    replyOk("clear_abort");
    emitState();
    return;
  }

  if (s.startsWith("mask=") || s.startsWith("MASK=")) {
    if (abort_latched) {
      replyErr("abort", "latched");
      return;
    }
    uint8_t m = parseHexOrDecMask(s.substring(5));
    applyMask('A', m);
    replyOk("mask");
    emitState();
    return;
  }

  if (s.startsWith("all=") || s.startsWith("ALL=")) {
    if (abort_latched) {
      replyErr("abort", "latched");
      return;
    }
    int v = s.substring(4).toInt();
    applyMask('A', v ? 0xFF : 0x00);
    replyOk("all");
    emitState();
    return;
  }

  // rN=1 / rN=0
  if (s.length() > 2 && (s[0] == 'r' || s[0] == 'R')) {
    if (abort_latched) {
      replyErr("abort", "latched");
      return;
    }
    int eq = s.indexOf('=');
    if (eq < 0) {
      replyErr("parse", "missing_equal");
      return;
    }
    int ch = s.substring(1, eq).toInt();
    int v = s.substring(eq + 1).toInt();
    if (!setRelay('A', (uint8_t)ch, v != 0)) {
      replyErr("range", "rN invalid");
      return;
    }
    replyOk("relay");
    emitState();
    return;
  }

  replyErr("unknown", "legacy_cmd");
}

static void handleProtocolV2(const String& line) {
  String cmd = line;
  cmd.trim();
  if (cmd.length() == 0) return;

  String upper = cmd;
  upper.toUpperCase();

  if (upper.equals("PING")) {
    replyOk("PONG");
    return;
  }

  if (upper.equals("STATUS")) {
    replyOk("status");
    emitState();
    return;
  }

  if (upper.equals("ABORT")) {
    doAbort();
    replyOk("abort");
    emitState();
    return;
  }

  if (upper.equals("CLEAR_ABORT")) {
    clearAbort();
    replyOk("clear_abort");
    emitState();
    return;
  }

  if (upper.startsWith("MODE ")) {
    String modeTok = cmd.substring(5);
    modeTok.trim();
    StandMode nextMode;
    if (!parseMode(modeTok, nextMode)) {
      replyErr("mode", "invalid");
      return;
    }

    if (abort_latched && nextMode != MODE_SAFE) {
      replyErr("abort", "latched");
      return;
    }

    setStandMode(nextMode);
    replyOk("mode");
    emitState();
    return;
  }

  if (upper.startsWith("OUT ")) {
    if (abort_latched) {
      replyErr("abort", "latched");
      return;
    }

    String boardStr, chStr, onStr;
    if (!getTokenValue(cmd, "board", boardStr) ||
        !getTokenValue(cmd, "ch", chStr) ||
        !getTokenValue(cmd, "on", onStr)) {
      replyErr("parse", "out_missing_field");
      return;
    }

    char board = boardStr.charAt(0);
    int ch = chStr.toInt();
    int on = onStr.toInt();

    if (!boardAvailable(board)) {
      replyErr("board_unavailable", "out");
      return;
    }

    if (!setRelay(board, (uint8_t)ch, on != 0)) {
      replyErr("range", "ch_1_8");
      return;
    }

    replyOk("out");
    emitState();
    return;
  }

  if (upper.startsWith("MASK ")) {
    if (abort_latched) {
      replyErr("abort", "latched");
      return;
    }

    String boardStr, valueStr;
    if (!getTokenValue(cmd, "board", boardStr) || !getTokenValue(cmd, "value", valueStr)) {
      replyErr("parse", "mask_missing_field");
      return;
    }

    char board = boardStr.charAt(0);
    if (!boardAvailable(board)) {
      replyErr("board_unavailable", "mask");
      return;
    }

    uint8_t mask = parseHexOrDecMask(valueStr);
    if (!applyMask(board, mask)) {
      replyErr("mask", "apply_failed");
      return;
    }

    replyOk("mask");
    emitState();
    return;
  }

  // Fallback for existing commands from your current firmware toolchain
  if (cmd.startsWith("r") || cmd.startsWith("R") || cmd.startsWith("mask=") || cmd.startsWith("MASK=") ||
      cmd.startsWith("all=") || cmd.startsWith("ALL=") || cmd.equalsIgnoreCase("abort") ||
      cmd.equalsIgnoreCase("clear") || cmd.equalsIgnoreCase("clear_abort") || cmd.equalsIgnoreCase("status")) {
    handleLegacyCommand(cmd);
    return;
  }

  replyErr("unknown", "command");
}

static void pollUsb() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      handleProtocolV2(line_buf);
      line_buf = "";
    } else if (line_buf.length() < 220) {
      line_buf += c;
    }
  }
}

// ================== SETUP / LOOP ==================
void setup() {
  Serial.begin(USB_BAUD);

  for (uint8_t i = 0; i < 8; i++) {
    pinMode(RELAY_A_PINS[i], OUTPUT);
    writeRelayPin(RELAY_A_PINS[i], false);
  }

#if ENABLE_BOARD_B
  for (uint8_t i = 0; i < 8; i++) {
    pinMode(RELAY_B_PINS[i], OUTPUT);
    writeRelayPin(RELAY_B_PINS[i], false);
  }
#endif

  forceSafeOutputs();
  stand_mode = MODE_SAFE;
  abort_latched = false;

  Serial.println("ECU ready protocol=v2");
  emitState();
}

void loop() {
  pollUsb();
}
