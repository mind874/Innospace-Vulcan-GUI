import { describe, expect, it } from "vitest";
import {
  applyReplayForceAdjustments,
  buildReplayOutputLanes,
  clipReplayTelemetry,
  filterReplayHistoryWindow,
  pickReplayPointAtOrBefore
} from "../shared/replay";
import type { LogicalOutputConfig, RecordedEvent, TelemetryPoint } from "../shared/types";

const OUTPUTS: LogicalOutputConfig[] = [
  {
    id: "press_1",
    name: "Fuel Tank Press",
    kind: "VALVE",
    valveType: "NO",
    role: "PRESS_1",
    address: { channel: 1 },
    critical: true
  },
  {
    id: "spark_power",
    name: "Igniter",
    kind: "SPARK",
    role: "SPARK_POWER",
    address: { channel: 5 },
    critical: true
  }
];

describe("replay helpers", () => {
  it("picks the latest telemetry point at or before the cursor", () => {
    const telemetry: TelemetryPoint[] = [
      { timestampMs: 1000, forceN: 1, pressureBar: 0, currentMa: 4, tempC: 20 },
      { timestampMs: 2000, forceN: 2, pressureBar: 0, currentMa: 4, tempC: 20 },
      { timestampMs: 3000, forceN: 3, pressureBar: 0, currentMa: 4, tempC: 20 }
    ];

    expect(pickReplayPointAtOrBefore(telemetry, 2500)?.forceN).toBe(2);
    expect(pickReplayPointAtOrBefore(telemetry, 999)?.forceN).toBe(1);
  });

  it("filters replay history to the selected trailing window", () => {
    const telemetry: TelemetryPoint[] = [
      { timestampMs: 1000, forceN: 1, pressureBar: 0, currentMa: 4, tempC: 20 },
      { timestampMs: 3500, forceN: 2, pressureBar: 0, currentMa: 4, tempC: 20 },
      { timestampMs: 5000, forceN: 3, pressureBar: 0, currentMa: 4, tempC: 20 }
    ];

    expect(filterReplayHistoryWindow(telemetry, 5000, 1).map((point) => point.timestampMs)).toEqual([5000]);
    expect(filterReplayHistoryWindow(telemetry, 5000, 3).map((point) => point.timestampMs)).toEqual([3500, 5000]);
    expect(filterReplayHistoryWindow(telemetry, 5000, 0).map((point) => point.timestampMs)).toEqual([1000, 3500, 5000]);
    expect(clipReplayTelemetry(telemetry, 2000, 4000).map((point) => point.timestampMs)).toEqual([3500]);
  });

  it("builds active output lanes from output state events", () => {
    const events: RecordedEvent[] = [
      {
        tsMs: 1000,
        kind: "OUTPUT_STATE",
        source: "CONTROL",
        outputId: "press_1",
        physicalOpen: true
      },
      {
        tsMs: 2500,
        kind: "OUTPUT_STATE",
        source: "CONTROL",
        outputId: "press_1",
        physicalOpen: false
      },
      {
        tsMs: 3000,
        kind: "OUTPUT_STATE",
        source: "CONTROL",
        outputId: "spark_power",
        coilEnergized: true
      }
    ];

    const lanes = buildReplayOutputLanes(OUTPUTS, events, 0, 5000);
    expect(lanes[0]?.segments).toEqual([{ startMs: 1000, endMs: 2500 }]);
    expect(lanes[1]?.segments).toEqual([{ startMs: 3000, endMs: 5000 }]);
  });

  it("applies replay-only force calibration without mutating raw data", () => {
    const telemetry: TelemetryPoint[] = [
      { timestampMs: 1000, forceN: 10, forceRaw: 4, pressureBar: 0, currentMa: 4, tempC: 20 },
      { timestampMs: 2000, forceN: 12, forceRaw: 5, pressureBar: 0, currentMa: 4, tempC: 20 }
    ];

    const adjusted = applyReplayForceAdjustments(telemetry, {
      calibrationSource: "RAW",
      calibrationEnabled: true,
      rawLow: 4,
      rawHigh: 5,
      valueHigh: 100
    });

    expect(adjusted[0]?.forceN).toBeCloseTo(0, 8);
    expect(adjusted[1]?.forceN).toBe(100);
    expect(adjusted[0]?.forceRaw).toBe(4);
    expect(telemetry[0]?.forceN).toBe(10);
  });
});
