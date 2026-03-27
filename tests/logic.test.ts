import { describe, expect, it } from "vitest";
import { defaultConfig } from "../shared/defaults";
import {
  averageTelemetryRange,
  averageTelemetryWindowCenteredAt,
  averageTelemetryWindowEndingAt,
  applyLoadCellCalibration,
  applyTwoPointCalibration,
  computePhysicalOpen,
  desiredOpenToCoil,
  isCriticalActionAllowed,
  isValve,
  zeroPressureCalibrationAtVoltage,
  zeroLoadCellCalibrationAtRaw
} from "../shared/logic";

describe("valve state conversion", () => {
  const ncValve = defaultConfig.outputs.find((out) => out.id === "gox_main")!;
  const noValve = {
    ...ncValve,
    id: "no_fixture",
    name: "NO fixture",
    valveType: "NO" as const
  };
  const unspecifiedValveType = {
    ...ncValve,
    id: "unspecified_fixture",
    name: "Unspecified valve type fixture",
    valveType: undefined
  };

  it("maps NC valve coil to physical position", () => {
    expect(isValve(ncValve)).toBe(true);
    expect(computePhysicalOpen(ncValve, false)).toBe(false);
    expect(computePhysicalOpen(ncValve, true)).toBe(true);
  });

  it("maps NO valve coil to physical position", () => {
    expect(isValve(noValve)).toBe(true);
    expect(computePhysicalOpen(noValve, false)).toBe(true);
    expect(computePhysicalOpen(noValve, true)).toBe(false);
  });

  it("defaults missing valve type to NC-safe behavior", () => {
    expect(isValve(unspecifiedValveType)).toBe(true);
    expect(computePhysicalOpen(unspecifiedValveType, false)).toBe(false);
    expect(computePhysicalOpen(unspecifiedValveType, true)).toBe(true);
  });

  it("converts desired physical state to coil command", () => {
    expect(desiredOpenToCoil(ncValve, true)).toBe(true);
    expect(desiredOpenToCoil(ncValve, false)).toBe(false);
    expect(desiredOpenToCoil(noValve, true)).toBe(false);
    expect(desiredOpenToCoil(noValve, false)).toBe(true);
    expect(desiredOpenToCoil(unspecifiedValveType, true)).toBe(true);
    expect(desiredOpenToCoil(unspecifiedValveType, false)).toBe(false);
  });
});

describe("critical-output access policy", () => {
  it("allows critical outputs in ARM and AUTOSEQ", () => {
    expect(isCriticalActionAllowed("ARM", false)).toBe(true);
    expect(isCriticalActionAllowed("AUTOSEQ_RUNNING", false)).toBe(true);
  });

  it("respects manual policy toggle", () => {
    expect(isCriticalActionAllowed("MANUAL", true)).toBe(true);
    expect(isCriticalActionAllowed("MANUAL", false)).toBe(false);
  });

  it("blocks critical outputs in SAFE", () => {
    expect(isCriticalActionAllowed("SAFE", true)).toBe(false);
    expect(isCriticalActionAllowed("ABORTED_SAFE", true)).toBe(false);
  });
});

describe("load-cell zeroing helpers", () => {
  it("zeros live raw data while preserving two-point span", () => {
    const calibration = {
      enabled: false,
      mode: "TWO_POINT" as const,
      rawLow: 100,
      valueLow: 0,
      rawHigh: 600,
      valueHigh: 500,
      points: [],
      unit: "N"
    };

    const next = zeroLoadCellCalibrationAtRaw(calibration, 240);

    expect(next.enabled).toBe(true);
    expect(next.rawLow).toBe(240);
    expect(next.rawHigh).toBe(740);
    expect(next.valueLow).toBe(0);
    expect(applyLoadCellCalibration(240, next)).toBe(0);
    expect(applyLoadCellCalibration(740, next)).toBe(500);
  });

  it("shifts piecewise raw points so the live reading becomes the zero anchor", () => {
    const calibration = {
      enabled: true,
      mode: "PIECEWISE" as const,
      rawLow: 0,
      valueLow: 0,
      rawHigh: 1000,
      valueHigh: 1000,
      points: [
        { id: "zero", raw: 110, value: 0 },
        { id: "high", raw: 610, value: 500 }
      ],
      unit: "N"
    };

    const next = zeroLoadCellCalibrationAtRaw(calibration, 240);

    expect(next.points[0]?.raw).toBe(240);
    expect(next.points[1]?.raw).toBe(740);
    expect(applyLoadCellCalibration(240, next)).toBe(0);
    expect(applyLoadCellCalibration(740, next)).toBe(500);
  });
});

describe("telemetry averaging helpers", () => {
  const history = [
    { timestampMs: 1000, forceN: 10, forceRaw: 1, pressureBar: 0, currentMa: 4, tempC: 20 },
    { timestampMs: 1500, forceN: 20, forceRaw: 3, pressureBar: 0, currentMa: 4, tempC: 20 },
    { timestampMs: 2000, forceN: 30, forceRaw: 5, pressureBar: 0, currentMa: 4, tempC: 20 },
    { timestampMs: 2600, forceN: 40, forceRaw: 7, pressureBar: 0, currentMa: 4, tempC: 20 }
  ];

  it("averages telemetry over an explicit range", () => {
    expect(averageTelemetryRange(history, 1200, 2100, (point) => point.forceRaw)).toBe(4);
  });

  it("averages a trailing window ending at the latest timestamp", () => {
    expect(averageTelemetryWindowEndingAt(history, 2600, 1000, (point) => point.forceRaw)).toBe(6);
  });

  it("averages a centered cursor window", () => {
    expect(averageTelemetryWindowCenteredAt(history, 2000, 1000, (point) => point.forceRaw)).toBe(4);
  });
});

describe("pressure zeroing helpers", () => {
  it("zeros live pressure voltage while preserving the configured high point", () => {
    const calibration = {
      enabled: false,
      voltageLow: 0.48,
      valueLow: 0,
      voltageHigh: 2.4,
      valueHigh: 250,
      unit: "bar"
    };

    const next = zeroPressureCalibrationAtVoltage(calibration, 0.42);

    expect(next.enabled).toBe(true);
    expect(next.voltageLow).toBe(0.42);
    expect(next.valueLow).toBe(0);
    expect(next.voltageHigh).toBe(2.4);
    expect(applyTwoPointCalibration(0.42, next)).toBe(0);
  });
});

describe("default pressure calibration ranges", () => {
  it("uses 0.48 V zero, 2.4 V full-scale, 250 bar defaults for tank transducers, and 25 bar for the rest", () => {
    expect(defaultConfig.pressureCalibration.channels.p1_v.enabled).toBe(true);
    expect(defaultConfig.pressureCalibration.channels.p1_v.voltageLow).toBe(0.48);
    expect(defaultConfig.pressureCalibration.channels.p1_v.voltageHigh).toBe(2.4);
    expect(defaultConfig.pressureCalibration.channels.p1_v.valueHigh).toBe(25);
    expect(defaultConfig.pressureCalibration.channels.p7_v.valueHigh).toBe(25);
    expect(defaultConfig.pressureCalibration.channels.p8_v.enabled).toBe(true);
    expect(defaultConfig.pressureCalibration.channels.p8_v.voltageLow).toBe(0.48);
    expect(defaultConfig.pressureCalibration.channels.p8_v.voltageHigh).toBe(2.4);
    expect(defaultConfig.pressureCalibration.channels.p8_v.valueHigh).toBe(250);
    expect(defaultConfig.pressureCalibration.channels.p9_v.enabled).toBe(true);
    expect(defaultConfig.pressureCalibration.channels.p9_v.voltageLow).toBe(0.48);
    expect(defaultConfig.pressureCalibration.channels.p9_v.voltageHigh).toBe(2.4);
    expect(defaultConfig.pressureCalibration.channels.p9_v.valueHigh).toBe(250);
  });
});
