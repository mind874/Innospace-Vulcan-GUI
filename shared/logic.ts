import type {
  LoadCellCalibrationConfig,
  LoadCellCalibrationPoint,
  LogicalOutputConfig,
  OutputRuntimeState,
  PressureCalibrationChannel,
  PressureCalibrationChannelId,
  PressureCalibratedField,
  PressureVoltageField,
  StandConfig,
  StandMode,
  TelemetryPoint
} from "./types";

export const PRESSURE_CALIBRATION_CHANNEL_IDS: PressureCalibrationChannelId[] = [
  "p1_v",
  "p2_v",
  "p3_v",
  "p4_v",
  "p5_v",
  "p6_v",
  "p7_v",
  "p8_v",
  "p9_v"
];

export const PRESSURE_VOLTAGE_FIELDS: PressureVoltageField[] = [
  "p1V",
  "p2V",
  "p3V",
  "p4V",
  "p5V",
  "p6V",
  "p7V",
  "p8V",
  "p9V"
];

export const PRESSURE_CALIBRATED_FIELDS: PressureCalibratedField[] = [
  "p1Cal",
  "p2Cal",
  "p3Cal",
  "p4Cal",
  "p5Cal",
  "p6Cal",
  "p7Cal",
  "p8Cal",
  "p9Cal"
];

export const THERMOCOUPLE_FIELDS = ["tc1C", "tc2C", "tc3C", "tc4C"] as const;

export function voltageFieldFromCalibrationChannel(channelId: PressureCalibrationChannelId): PressureVoltageField {
  return `${channelId.slice(0, 2)}V` as PressureVoltageField;
}

export function calibratedFieldFromCalibrationChannel(channelId: PressureCalibrationChannelId): PressureCalibratedField {
  return `${channelId.slice(0, 2)}Cal` as PressureCalibratedField;
}

export function applyTwoPointCalibration(
  voltage: number,
  calibration: PressureCalibrationChannel
): number | null {
  if (!Number.isFinite(voltage) || !calibration.enabled) return null;
  const dv = calibration.voltageHigh - calibration.voltageLow;
  if (!Number.isFinite(dv) || Math.abs(dv) < 1e-9) return null;
  const ratio = (voltage - calibration.voltageLow) / dv;
  const value = calibration.valueLow + ratio * (calibration.valueHigh - calibration.valueLow);
  if (!Number.isFinite(value)) return null;
  return value;
}

export function zeroPressureCalibrationAtVoltage(
  calibration: PressureCalibrationChannel,
  liveVoltage: number
): PressureCalibrationChannel {
  const next: PressureCalibrationChannel = {
    ...calibration,
    enabled: true,
    valueLow: 0
  };

  if (!Number.isFinite(liveVoltage)) {
    return next;
  }

  next.voltageLow = liveVoltage;
  const minSpan = 0.001;
  if (!Number.isFinite(next.voltageHigh) || next.voltageHigh <= liveVoltage + minSpan) {
    next.voltageHigh = liveVoltage + minSpan;
  }

  return next;
}

export function applyLinearCalibration(
  raw: number,
  calibration: { enabled: boolean; rawLow: number; valueLow: number; rawHigh: number; valueHigh: number }
): number | null {
  if (!Number.isFinite(raw) || !calibration.enabled) return null;
  const dv = calibration.rawHigh - calibration.rawLow;
  if (!Number.isFinite(dv) || Math.abs(dv) < 1e-9) return null;
  const ratio = (raw - calibration.rawLow) / dv;
  const value = calibration.valueLow + ratio * (calibration.valueHigh - calibration.valueLow);
  if (!Number.isFinite(value)) return null;
  return value;
}

export function averageTelemetryRange(
  history: TelemetryPoint[],
  fromMs: number,
  toMs: number,
  select: (point: TelemetryPoint) => number | undefined | null
): number | null {
  if (history.length === 0) return null;
  const startMs = Math.min(fromMs, toMs);
  const endMs = Math.max(fromMs, toMs);
  let sum = 0;
  let count = 0;

  for (const point of history) {
    if (point.timestampMs < startMs || point.timestampMs > endMs) continue;
    const value = select(point);
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    sum += value;
    count += 1;
  }

  if (count <= 0) return null;
  return sum / count;
}

export function averageTelemetryWindowEndingAt(
  history: TelemetryPoint[],
  endMs: number,
  windowMs: number,
  select: (point: TelemetryPoint) => number | undefined | null
): number | null {
  const safeWindowMs = Math.max(0, windowMs);
  return averageTelemetryRange(history, endMs - safeWindowMs, endMs, select);
}

export function averageTelemetryWindowCenteredAt(
  history: TelemetryPoint[],
  centerMs: number,
  windowMs: number,
  select: (point: TelemetryPoint) => number | undefined | null
): number | null {
  const halfWindowMs = Math.max(0, windowMs) / 2;
  return averageTelemetryRange(history, centerMs - halfWindowMs, centerMs + halfWindowMs, select);
}

function normalizePiecewisePoints(points: LoadCellCalibrationPoint[]): LoadCellCalibrationPoint[] {
  const uniqueByRaw = new Map<number, LoadCellCalibrationPoint>();
  for (const point of points) {
    if (!Number.isFinite(point.raw) || !Number.isFinite(point.value)) continue;
    uniqueByRaw.set(point.raw, point);
  }
  return [...uniqueByRaw.values()].sort((a, b) => a.raw - b.raw);
}

function interpolateSegment(raw: number, left: LoadCellCalibrationPoint, right: LoadCellCalibrationPoint): number {
  const dr = right.raw - left.raw;
  if (!Number.isFinite(dr) || Math.abs(dr) < 1e-9) return left.value;
  const ratio = (raw - left.raw) / dr;
  return left.value + ratio * (right.value - left.value);
}

export function applyLoadCellCalibration(raw: number, calibration: LoadCellCalibrationConfig): number | null {
  if (!Number.isFinite(raw) || !calibration.enabled) return null;

  if (calibration.mode === "PIECEWISE") {
    const points = normalizePiecewisePoints(calibration.points);
    if (points.length >= 2) {
      const first = points[0];
      const second = points[1];
      const last = points[points.length - 1];
      const penultimate = points[points.length - 2];
      if (!first || !second || !last || !penultimate) return null;

      if (raw <= first.raw) {
        const value = interpolateSegment(raw, first, second);
        return Number.isFinite(value) ? value : null;
      }
      if (raw >= last.raw) {
        const value = interpolateSegment(raw, penultimate, last);
        return Number.isFinite(value) ? value : null;
      }

      for (let i = 0; i < points.length - 1; i += 1) {
        const left = points[i];
        const right = points[i + 1];
        if (!left || !right) continue;
        if (raw < left.raw || raw > right.raw) continue;
        const value = interpolateSegment(raw, left, right);
        return Number.isFinite(value) ? value : null;
      }
    }
  }

  return applyLinearCalibration(raw, calibration);
}

export function zeroLoadCellCalibrationAtRaw(
  calibration: LoadCellCalibrationConfig,
  liveRaw: number
): LoadCellCalibrationConfig {
  const next: LoadCellCalibrationConfig = {
    ...calibration,
    enabled: true,
    points: calibration.points.map((point) => ({ ...point }))
  };

  if (!Number.isFinite(liveRaw)) {
    return next;
  }

  const rawSpan = calibration.rawHigh - calibration.rawLow;
  const safeRawSpan = Number.isFinite(rawSpan) && Math.abs(rawSpan) >= 1e-9 ? rawSpan : 1000;

  next.rawLow = liveRaw;
  next.rawHigh = liveRaw + safeRawSpan;
  next.valueLow = 0;

  if (calibration.mode === "PIECEWISE" && next.points.length > 0) {
    const zeroAnchor = next.points.reduce((best, point) =>
      Math.abs(point.value) < Math.abs(best.value) ? point : best
    );
    const pointDelta = liveRaw - zeroAnchor.raw;
    next.points = next.points.map((point) => ({
      ...point,
      raw: point.raw + pointDelta
    }));
  }

  return next;
}

export function isValve(output: LogicalOutputConfig): boolean {
  return output.kind === "VALVE";
}

function valveTypeOrDefault(output: LogicalOutputConfig): "NO" | "NC" {
  return output.valveType === "NO" ? "NO" : "NC";
}

export function computePhysicalOpen(output: LogicalOutputConfig, coilEnergized: boolean): boolean | null {
  if (!isValve(output)) return null;
  if (valveTypeOrDefault(output) === "NC") return coilEnergized;
  return !coilEnergized;
}

export function desiredOpenToCoil(output: LogicalOutputConfig, open: boolean): boolean {
  if (!isValve(output)) {
    throw new Error(`Output ${output.id} is not a valve`);
  }
  if (valveTypeOrDefault(output) === "NC") return open;
  return !open;
}

export function createInitialRuntimeOutputs(config: StandConfig): OutputRuntimeState[] {
  return config.outputs.map((output) => ({
    outputId: output.id,
    coilEnergized: false,
    physicalOpen: computePhysicalOpen(output, false)
  }));
}

export function clampTelemetryHistory(history: TelemetryPoint[], maxSize: number): TelemetryPoint[] {
  if (history.length <= maxSize) return history;
  return history.slice(history.length - maxSize);
}

export function isCriticalActionAllowed(mode: StandMode, manualAllowsCritical: boolean): boolean {
  if (mode === "ARM" || mode === "AUTOSEQ_RUNNING") return true;
  if (mode === "MANUAL") return manualAllowsCritical;
  return false;
}
