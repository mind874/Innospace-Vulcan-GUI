import type {
  PressureCalibratedField,
  PressureCalibrationChannelId,
  PressureVoltageField,
  ThermocoupleField
} from "./types";

export const PRESSURE_SENSOR_NAME_BY_CHANNEL: Record<PressureCalibrationChannelId, string> = {
  p1_v: "Chamber Pressure",
  p2_v: "Fuel Injection Pressure",
  p3_v: "Ox Injection Pressure",
  p4_v: "Fuel Upstream",
  p5_v: "Ox Upstream",
  p6_v: "Fuel dp",
  p7_v: "Ox dp",
  p8_v: "Ox Tank Pressure",
  p9_v: "Fuel Tank Pressure"
};

export const PRESSURE_SENSOR_SHORT_BY_CHANNEL: Record<PressureCalibrationChannelId, string> = {
  p1_v: "Chamber P",
  p2_v: "Fuel Inj P",
  p3_v: "Ox Inj P",
  p4_v: "Fuel Upstream",
  p5_v: "Ox Upstream",
  p6_v: "Fuel dp",
  p7_v: "Ox dp",
  p8_v: "Ox Tank P",
  p9_v: "Fuel Tank P"
};

export const PRESSURE_SENSOR_SHORT_BY_RAW_FIELD: Record<PressureVoltageField, string> = {
  p1V: "Chamber P",
  p2V: "Fuel Inj P",
  p3V: "Ox Inj P",
  p4V: "Fuel Upstream",
  p5V: "Ox Upstream",
  p6V: "Fuel dp",
  p7V: "Ox dp",
  p8V: "Ox Tank P",
  p9V: "Fuel Tank P"
};

export const PRESSURE_SENSOR_SHORT_BY_CAL_FIELD: Record<PressureCalibratedField, string> = {
  p1Cal: "Chamber P",
  p2Cal: "Fuel Inj P",
  p3Cal: "Ox Inj P",
  p4Cal: "Fuel Upstream",
  p5Cal: "Ox Upstream",
  p6Cal: "Fuel dp",
  p7Cal: "Ox dp",
  p8Cal: "Ox Tank P",
  p9Cal: "Fuel Tank P"
};

export const THERMOCOUPLE_NAME_BY_FIELD: Record<ThermocoupleField, string> = {
  tc1C: "Ox Flow Temperature",
  tc2C: "Fuel Flow Temperature",
  tc3C: "Chamber Temp 1",
  tc4C: "Chamber Temp 2"
};

export const THERMOCOUPLE_SHORT_BY_FIELD: Record<ThermocoupleField, string> = {
  tc1C: "Ox Flow T",
  tc2C: "Fuel Flow T",
  tc3C: "Chamber T1",
  tc4C: "Chamber T2"
};
