import type { LoadCellCalibrationPoint, StandConfig } from "./types";

function createDefaultPressureCalibrationChannel(valueHigh: number) {
  return {
    enabled: true,
    voltageLow: 0.48,
    valueLow: 0,
    voltageHigh: 2.4,
    valueHigh,
    unit: "bar"
  } as const;
}

const defaultPressureCalibration25Bar = createDefaultPressureCalibrationChannel(25);
const defaultPressureCalibration250Bar = createDefaultPressureCalibrationChannel(250);

const defaultLoadCellCalibration = {
  enabled: false,
  mode: "TWO_POINT",
  rawLow: 0,
  valueLow: 0,
  rawHigh: 1000,
  valueHigh: 1000,
  points: [] as LoadCellCalibrationPoint[],
  unit: "N"
} as const;

const defaultThermocoupleCalibrationChannel = {
  enabled: false,
  gain: 1,
  offset: 0
} as const;

export const defaultConfig: StandConfig = {
  serial: {
    portPath: "",
    baud: 460800,
    transportMode: "USB"
  },
  outputs: [
    {
      id: "press_2",
      name: "Fuel Tank Press",
      kind: "VALVE",
      valveType: "NC",
      role: "PRESS_2",
      address: { channel: 7 },
      critical: false
    },
    {
      id: "ch4_main",
      name: "MFV",
      kind: "VALVE",
      valveType: "NC",
      role: "CH4_MAIN",
      address: { channel: 1 },
      critical: true
    },
    {
      id: "press_1",
      name: "GOx Tank Press",
      kind: "VALVE",
      valveType: "NC",
      role: "PRESS_1",
      address: { channel: 8 },
      critical: false
    },
    {
      id: "gox_main",
      name: "MOV",
      kind: "VALVE",
      valveType: "NC",
      role: "GOX_MAIN",
      address: { channel: 2 },
      critical: true
    },
    {
      id: "spark_power",
      name: "Igniter 1",
      kind: "SPARK",
      role: "SPARK_POWER",
      address: { channel: 5 },
      critical: true
    },
    {
      id: "spare_8",
      name: "Igniter 2 (backup)",
      kind: "SPARK",
      role: "GENERIC",
      address: { channel: 6 },
      critical: true
    }
  ],
  armPreset: [
    { kind: "SET_VALVE_POSITION", outputId: "press_1", open: false },
    { kind: "SET_VALVE_POSITION", outputId: "press_2", open: false },
    { kind: "SET_VALVE_POSITION", outputId: "gox_main", open: false },
    { kind: "SET_VALVE_POSITION", outputId: "ch4_main", open: false },
    { kind: "SET_COIL", outputId: "spark_power", energized: false }
  ],
  autosequenceTemplate: [
    {
      id: "spark_on",
      name: "Ignition On",
      outputId: "spark_power",
      startAtMs: 0,
      durationMs: 4000
    },
    {
      id: "open_main",
      name: "Open MOV",
      outputId: "gox_main",
      startAtMs: 1000,
      durationMs: 3000
    },
    {
      id: "open_main_fuel",
      name: "Open MFV",
      outputId: "ch4_main",
      startAtMs: 1000,
      durationMs: 3000
    },
  ],
  policy: {
    manualAllowsCritical: false,
    abortRequiresClear: true
  },
  pressureCalibration: {
    faultLowVoltage: 0.01,
    channels: {
      p1_v: { ...defaultPressureCalibration25Bar },
      p2_v: { ...defaultPressureCalibration25Bar },
      p3_v: { ...defaultPressureCalibration25Bar },
      p4_v: { ...defaultPressureCalibration25Bar },
      p5_v: { ...defaultPressureCalibration25Bar },
      p6_v: { ...defaultPressureCalibration25Bar },
      p7_v: { ...defaultPressureCalibration25Bar },
      p8_v: { ...defaultPressureCalibration250Bar },
      p9_v: { ...defaultPressureCalibration250Bar }
    }
  },
  loadCellCalibration: { ...defaultLoadCellCalibration },
  thermocoupleCalibration: {
    channels: {
      tc1C: { ...defaultThermocoupleCalibrationChannel },
      tc2C: { ...defaultThermocoupleCalibrationChannel },
      tc3C: { ...defaultThermocoupleCalibrationChannel },
      tc4C: { ...defaultThermocoupleCalibrationChannel }
    }
  }
};
