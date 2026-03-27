import { describe, expect, it } from "vitest";
import { defaultConfig } from "../shared/defaults";
import type { TelemetryPoint } from "../shared/types";
import { buildTelemetryMetricDefs, downsampleForRender } from "../src/components/telemetryMetrics";

describe("telemetry metric modes", () => {
  it("switches replay metrics between calibrated and raw representations", () => {
    const point: TelemetryPoint = {
      timestampMs: 1,
      forceN: 120,
      forceRaw: 42,
      pressureBar: 0,
      currentMa: 4,
      tempC: 20,
      p1V: 1.23,
      p1Cal: 7.5
    };

    const calibratedDefs = buildTelemetryMetricDefs(defaultConfig, "CALIBRATED");
    const rawDefs = buildTelemetryMetricDefs(defaultConfig, "RAW");

    const calibratedPressure = calibratedDefs.find((metric) => metric.key === "p1");
    const rawPressure = rawDefs.find((metric) => metric.key === "p1");
    const calibratedForce = calibratedDefs.find((metric) => metric.key === "forceN");
    const rawForce = rawDefs.find((metric) => metric.key === "forceN");

    expect(calibratedPressure?.unit).toBe("bar");
    expect(calibratedPressure?.valueAt(point)).toBe(7.5);
    expect(rawPressure?.unit).toBe("V");
    expect(rawPressure?.valueAt(point)).toBe(1.23);
    expect(rawPressure?.secondaryTextAt?.(point)).toBe("7.50 bar");

    expect(calibratedForce?.unit).toBe("N");
    expect(calibratedForce?.valueAt(point)).toBe(120);
    expect(rawForce?.unit).toBe("counts");
    expect(rawForce?.valueAt(point)).toBe(42);
    expect(rawForce?.secondaryTextAt?.(point)).toBe("120.00 N");
  });

  it("can skip render downsampling when full-resolution replay is requested", () => {
    const values = [1, 2, 3, 4].map((value) => value);

    expect(downsampleForRender(values, null)).toEqual(values);
    expect(downsampleForRender(values, 2)).toEqual([1.5, 4]);
  });
});
