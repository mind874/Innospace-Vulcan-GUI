import {
  PRESSURE_SENSOR_NAME_BY_CHANNEL,
  THERMOCOUPLE_NAME_BY_FIELD
} from "@shared/channelNames";
import {
  applyTwoPointCalibration
} from "@shared/logic";
import type {
  PressureCalibratedField,
  PressureCalibrationChannel,
  PressureCalibrationChannelId,
  PressureVoltageField,
  StandConfig,
  TelemetryPoint,
  ThermocoupleField
} from "@shared/types";

export type PressureMetricKey = "p1" | "p2" | "p3" | "p4" | "p5" | "p6" | "p7" | "p8" | "p9";
export type TelemetryMetricMode = "CALIBRATED" | "RAW";
export type MetricKey =
  | "forceN"
  | PressureMetricKey
  | "tc1C"
  | "tc2C"
  | "tc3C"
  | "tc4C";

export interface MetricDef {
  key: MetricKey;
  label: string;
  unit: string;
  color: string;
  decimals: number;
  valueAt: (point: TelemetryPoint) => number | undefined;
  secondaryTextAt?: (point: TelemetryPoint) => string | null;
}

interface PressureMetricSpec {
  key: PressureMetricKey;
  channelId: PressureCalibrationChannelId;
  rawField: PressureVoltageField;
  calibratedField: PressureCalibratedField;
  fallbackField?: keyof TelemetryPoint;
}

export const DEFAULT_TELEMETRY_LAYOUT: Array<MetricKey | null> = [
  "p9",
  "p4",
  "p2",
  "tc2C",
  "p8",
  "p5",
  "p3",
  "tc1C",
  "p1",
  "p6",
  "p7",
  null,
  "forceN",
  "tc3C",
  "tc4C",
  null
];

export const DEFAULT_TELEMETRY_METRICS: MetricKey[] = DEFAULT_TELEMETRY_LAYOUT.filter(
  (metric): metric is MetricKey => metric !== null
);

const PRESSURE_METRICS: PressureMetricSpec[] = [
  {
    key: "p1",
    channelId: "p1_v",
    rawField: "p1V",
    calibratedField: "p1Cal",
    fallbackField: "pressureBar"
  },
  {
    key: "p2",
    channelId: "p2_v",
    rawField: "p2V",
    calibratedField: "p2Cal",
    fallbackField: "p2Bar"
  },
  {
    key: "p3",
    channelId: "p3_v",
    rawField: "p3V",
    calibratedField: "p3Cal",
    fallbackField: "p3Bar"
  },
  {
    key: "p4",
    channelId: "p4_v",
    rawField: "p4V",
    calibratedField: "p4Cal",
    fallbackField: "p4Bar"
  },
  {
    key: "p5",
    channelId: "p5_v",
    rawField: "p5V",
    calibratedField: "p5Cal",
    fallbackField: "p5Bar"
  },
  {
    key: "p6",
    channelId: "p6_v",
    rawField: "p6V",
    calibratedField: "p6Cal",
    fallbackField: "p6Bar"
  },
  {
    key: "p7",
    channelId: "p7_v",
    rawField: "p7V",
    calibratedField: "p7Cal",
    fallbackField: "p7Bar"
  },
  {
    key: "p8",
    channelId: "p8_v",
    rawField: "p8V",
    calibratedField: "p8Cal"
  },
  {
    key: "p9",
    channelId: "p9_v",
    rawField: "p9V",
    calibratedField: "p9Cal"
  }
];

const PRESSURE_COLORS = [
  "#80b8ff",
  "#6aa4ea",
  "#5a90cf",
  "#77a6d7",
  "#6d9bcb",
  "#6088b3",
  "#55789f",
  "#4a6b8f",
  "#405d7c"
];

export function finite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function metricNumber(point: TelemetryPoint, field: keyof TelemetryPoint): number | undefined {
  const value = point[field];
  return typeof value === "number" ? value : undefined;
}

function defaultPressureValueHigh(channelId: PressureCalibrationChannelId): number {
  return channelId === "p8_v" || channelId === "p9_v" ? 250 : 25;
}

function effectivePressureDisplayCalibration(
  config: StandConfig,
  channelId: PressureCalibrationChannelId
): PressureCalibrationChannel {
  const configured = config.pressureCalibration.channels[channelId];
  if (configured.enabled) return configured;
  return {
    ...configured,
    enabled: true,
    voltageLow: 0.48,
    voltageHigh: 2.4,
    valueHigh: defaultPressureValueHigh(channelId),
    unit: "bar"
  };
}

function pressureMetricValue(
  point: TelemetryPoint,
  config: StandConfig,
  metric: PressureMetricSpec
): number | undefined {
  const calibrated = metricNumber(point, metric.calibratedField);
  if (finite(calibrated)) return calibrated;

  const rawVoltage = metricNumber(point, metric.rawField);
  if (finite(rawVoltage)) {
    const converted = applyTwoPointCalibration(
      rawVoltage,
      effectivePressureDisplayCalibration(config, metric.channelId)
    );
    if (typeof converted === "number" && Number.isFinite(converted)) {
      return converted;
    }
  }

  if (!metric.fallbackField) return undefined;
  const fallback = metricNumber(point, metric.fallbackField);
  return finite(fallback) ? fallback : undefined;
}

function pressureSecondaryText(point: TelemetryPoint, metric: PressureMetricSpec): string | null {
  const rawVoltage = metricNumber(point, metric.rawField);
  if (!finite(rawVoltage)) return null;
  return `${rawVoltage.toFixed(3)} V`;
}

function pressureRawSecondaryText(
  point: TelemetryPoint,
  config: StandConfig,
  metric: PressureMetricSpec
): string | null {
  const engineeringValue = pressureMetricValue(point, config, metric);
  if (!finite(engineeringValue)) return null;
  const decimals = metric.channelId === "p8_v" || metric.channelId === "p9_v" ? 1 : 2;
  return `${engineeringValue.toFixed(decimals)} bar`;
}

export function buildTelemetryMetricDefs(
  config: StandConfig,
  mode: TelemetryMetricMode = "CALIBRATED"
): MetricDef[] {
  const rawPressureMode = mode === "RAW";
  const pressureMetrics: MetricDef[] = PRESSURE_METRICS.map((metric, index) => ({
    key: metric.key,
    label: PRESSURE_SENSOR_NAME_BY_CHANNEL[metric.channelId],
    unit: rawPressureMode ? "V" : "bar",
    color: PRESSURE_COLORS[index] ?? PRESSURE_COLORS[PRESSURE_COLORS.length - 1] ?? "#80b8ff",
    decimals: rawPressureMode ? 3 : metric.channelId === "p8_v" || metric.channelId === "p9_v" ? 1 : 2,
    valueAt: (point) =>
      rawPressureMode ? metricNumber(point, metric.rawField) : pressureMetricValue(point, config, metric),
    secondaryTextAt: (point) =>
      rawPressureMode ? pressureRawSecondaryText(point, config, metric) : pressureSecondaryText(point, metric)
  }));

  const thermocoupleFields: ThermocoupleField[] = ["tc1C", "tc2C", "tc3C", "tc4C"];
  const thermocoupleColors = ["#d5ad72", "#c79a63", "#b88652", "#ab7748"];
  const thermocoupleMetrics: MetricDef[] = thermocoupleFields.map((field, index) => ({
    key: field,
    label: THERMOCOUPLE_NAME_BY_FIELD[field],
    unit: "C",
    color: thermocoupleColors[index] ?? thermocoupleColors[thermocoupleColors.length - 1] ?? "#d5ad72",
    decimals: 2,
    valueAt: (point) => metricNumber(point, field)
  }));

  return [
    rawPressureMode
      ? {
          key: "forceN",
          label: "Thrust Raw Counts",
          unit: "counts",
          color: "#84d18a",
          decimals: 2,
          valueAt: (point) => metricNumber(point, "forceRaw") ?? metricNumber(point, "forceN"),
          secondaryTextAt: (point) => {
            const calibratedForce = metricNumber(point, "forceN");
            if (!finite(calibratedForce)) return null;
            return `${calibratedForce.toFixed(2)} N`;
          }
        }
      : {
          key: "forceN",
          label: "Thrust",
          unit: "N",
          color: "#84d18a",
          decimals: 2,
          valueAt: (point) => metricNumber(point, "forceN")
        },
    ...pressureMetrics,
    ...thermocoupleMetrics
  ];
}

export function linePath(
  values: Array<number | undefined>,
  min: number,
  max: number,
  width: number,
  height: number
): string {
  const span = max - min || 1;
  let path = "";
  let penDown = false;

  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (!finite(value)) {
      penDown = false;
      continue;
    }

    const x = values.length > 1 ? (i / (values.length - 1)) * width : width / 2;
    const y = height - ((value - min) / span) * height;
    path += `${penDown ? " L " : " M "}${x.toFixed(2)} ${y.toFixed(2)}`;
    penDown = true;
  }

  return path.trim();
}

export function findLatestFinite(values: Array<number | undefined>): number | undefined {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const value = values[i];
    if (finite(value)) return value;
  }
  return undefined;
}

export function downsampleForRender(
  values: Array<number | undefined>,
  maxPoints: number | null | undefined
): Array<number | undefined> {
  if (maxPoints === null || typeof maxPoints === "undefined") return values;
  if (values.length <= maxPoints) return values;
  if (maxPoints <= 1) return [values[values.length - 1]];

  const out: Array<number | undefined> = [];
  const bucketSize = values.length / maxPoints;

  for (let i = 0; i < maxPoints; i += 1) {
    const start = Math.floor(i * bucketSize);
    const computedEnd = Math.floor((i + 1) * bucketSize);
    const end = Math.min(values.length, Math.max(start + 1, computedEnd));

    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      const value = values[j];
      if (!finite(value)) continue;
      sum += value;
      count += 1;
    }

    out.push(count > 0 ? sum / count : undefined);
  }

  const latest = values[values.length - 1];
  if (finite(latest) && out.length > 0) {
    out[out.length - 1] = latest;
  }

  return out;
}

export function computeRange(values: Array<number | undefined>): { min: number; max: number } | null {
  const finiteValues = values.filter(finite);
  if (finiteValues.length < 2) return null;

  const minRaw = Math.min(...finiteValues);
  const maxRaw = Math.max(...finiteValues);
  const center = (minRaw + maxRaw) / 2;
  const spanRaw = maxRaw - minRaw;
  const minSpan = Math.max(Math.abs(center) * 0.1, 0.1);
  const span = Math.max(spanRaw, minSpan);
  const paddedSpan = span * 1.12;
  const min = center - paddedSpan / 2;
  const max = center + paddedSpan / 2;

  return { min, max };
}
