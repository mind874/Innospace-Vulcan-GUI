#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <Adafruit_ADS1X15.h>
#include <Adafruit_MAX31856.h>
#include "HX711.h"

// ================== Pins ==================
#define HX_DT   4
#define HX_SCK  5
#define MAX_CS  6

#define PRINT_HZ 80.0
#define PRINT_PERIOD_US (1000000.0 / PRINT_HZ)

// ================== Objects ==================
HX711 hx;
Adafruit_ADS1115 ads;
Adafruit_MAX31856 tc(MAX_CS);
elapsedMicros tPrint;

// ================== Calibration ==================
long hx_offset = 0;
float hx_scale = 1.0f;               // two-point calibration pending
float pressure_zero_voltage = 0.0f;  // 0 bar reference

// ADS1115 GAIN_ONE (±4.096V, 125uV/bit)
#define ADS_LSB 0.000125f

// ================== Helpers ==================
float adsToVolt(int16_t c) {
  return c * ADS_LSB;
}

float voltageToCurrent(float v) {
  return v / 0.12f; // 120 ohm shunt
}

float currentToBar(float mA) {
  // 4-20mA => 0-25bar
  return (mA - 4.0f) * (25.0f / 16.0f);
}

void setup() {
  Serial.begin(921600);
  while (!Serial) {
    ;
  }

  Serial.println("DAQ boot");

  Wire.begin();
  Wire.setClock(400000);

  if (!ads.begin(0x48)) {
    Serial.println("ERR ads1115_init");
  }
  ads.setGain(GAIN_ONE);

  hx.begin(HX_DT, HX_SCK);
  delay(200);

  SPI.begin();
  if (!tc.begin()) {
    Serial.println("ERR max31856_init");
  }
  tc.setThermocoupleType(MAX31856_TCTYPE_K);

  Serial.println("Calibrating zero state for 3 seconds...");
  delay(3000);

  hx_offset = hx.read_average(50);

  float sum = 0.0f;
  for (int i = 0; i < 50; i++) {
    sum += adsToVolt(ads.readADC_SingleEnded(1));
    delay(5);
  }
  pressure_zero_voltage = sum / 50.0f;

  Serial.print("DAQ ready hx_offset=");
  Serial.print(hx_offset);
  Serial.print(" pressure_zero_v=");
  Serial.println(pressure_zero_voltage, 6);
}

void loop() {
  if (tPrint < PRINT_PERIOD_US) return;
  tPrint = 0;

  long raw = hx.read();
  long adj = raw - hx_offset;
  float force_N = adj * hx_scale;

  float v = adsToVolt(ads.readADC_SingleEnded(1));
  float current_mA = voltageToCurrent(v);
  float pressure_bar = currentToBar(current_mA);

  float zero_current = voltageToCurrent(pressure_zero_voltage);
  float zero_bar = currentToBar(zero_current);
  pressure_bar -= zero_bar;
  if (pressure_bar < 0) pressure_bar = 0;

  float tempC = tc.readThermocoupleTemperature();

  // Machine-parseable DAQ frame
  Serial.print("DAQ force_N=");
  Serial.print(force_N, 2);
  Serial.print(" pressure_bar=");
  Serial.print(pressure_bar, 3);
  Serial.print(" current_mA=");
  Serial.print(current_mA, 2);
  Serial.print(" temp_C=");
  Serial.print(tempC, 2);
  Serial.print(" ts=");
  Serial.println(millis());
}
