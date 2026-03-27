import type { LogicalOutputConfig, OutputKind, RecordedEvent, TelemetryPoint } from "./types";

export interface ReplayOutputSegment {
  startMs: number;
  endMs: number;
}

export interface ReplayOutputLane {
  outputId: string;
  label: string;
  kind: OutputKind;
  segments: ReplayOutputSegment[];
}

export interface ReplayForceAdjustments {
  calibrationSource: "RECORDED" | "RAW";
  calibrationEnabled: boolean;
  rawLow: number;
  rawHigh: number;
  valueHigh: number;
}

function clampToRange(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveRecordedOutputActive(event: RecordedEvent): boolean | undefined {
  if (typeof event.physicalOpen === "boolean") return event.physicalOpen;
  if (typeof event.coilEnergized === "boolean") return event.coilEnergized;
  return undefined;
}

export function pickReplayPointAtOrBefore(history: TelemetryPoint[], tsMs: number): TelemetryPoint | null {
  if (history.length === 0) return null;

  let left = 0;
  let right = history.length - 1;
  let best = -1;

  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const row = history[mid];
    if (!row) break;
    if (row.timestampMs <= tsMs) {
      best = mid;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }

  if (best < 0) {
    return history[0] ?? null;
  }
  return history[best] ?? null;
}

export function filterReplayHistoryWindow(
  history: TelemetryPoint[],
  cursorMs: number,
  windowSec: number
): TelemetryPoint[] {
  if (history.length === 0) return [];
  const cutoffMs = windowSec <= 0 ? Number.NEGATIVE_INFINITY : cursorMs - windowSec * 1000;
  return history.filter((point) => point.timestampMs >= cutoffMs && point.timestampMs <= cursorMs);
}

export function clipReplayTelemetry(
  history: TelemetryPoint[],
  startMs: number,
  endMs: number
): TelemetryPoint[] {
  return history.filter((point) => point.timestampMs >= startMs && point.timestampMs <= endMs);
}

export function applyReplayForceAdjustments(
  history: TelemetryPoint[],
  adjustments: ReplayForceAdjustments
): TelemetryPoint[] {
  const rawLow = Number.isFinite(adjustments.rawLow) ? adjustments.rawLow : 0;
  const rawHigh = Number.isFinite(adjustments.rawHigh) ? adjustments.rawHigh : 1;
  const valueHigh = Number.isFinite(adjustments.valueHigh) ? adjustments.valueHigh : 0;
  const needsTransform = adjustments.calibrationEnabled;

  if (!needsTransform) {
    return history;
  }

  return history.map((point) => {
    let adjusted = point.forceN;

    if (adjustments.calibrationEnabled) {
      const base =
        adjustments.calibrationSource === "RAW" && typeof point.forceRaw === "number" && Number.isFinite(point.forceRaw)
          ? point.forceRaw
          : point.forceN;
      const span = rawHigh - rawLow;
      if (Number.isFinite(base) && Number.isFinite(span) && Math.abs(span) >= 1e-9 && Number.isFinite(valueHigh)) {
        adjusted = ((base - rawLow) / span) * valueHigh;
      }
    }

    if (!Number.isFinite(adjusted)) {
      return point;
    }
    return {
      ...point,
      forceN: adjusted
    };
  });
}

export function buildReplayOutputLanes(
  outputs: LogicalOutputConfig[],
  events: RecordedEvent[],
  startMs: number,
  endMs: number
): ReplayOutputLane[] {
  const outputMap = new Map(outputs.map((output) => [output.id, output]));
  const orderedIds = outputs.map((output) => output.id);
  const knownIds = new Set(orderedIds);

  for (const event of events) {
    if (event.kind !== "OUTPUT_STATE" || !event.outputId || knownIds.has(event.outputId)) continue;
    orderedIds.push(event.outputId);
    knownIds.add(event.outputId);
  }

  return orderedIds.map((outputId) => {
    const output = outputMap.get(outputId);
    const relevantEvents = events
      .filter((event) => event.kind === "OUTPUT_STATE" && event.outputId === outputId)
      .sort((left, right) => left.tsMs - right.tsMs);

    const segments: ReplayOutputSegment[] = [];
    let active = false;
    let segmentStart: number | null = null;

    for (const event of relevantEvents) {
      const nextActive = resolveRecordedOutputActive(event);
      if (typeof nextActive !== "boolean") continue;

      if (event.tsMs <= startMs) {
        active = nextActive;
        segmentStart = active ? startMs : null;
        continue;
      }

      if (event.tsMs > endMs) {
        break;
      }

      const atMs = clampToRange(event.tsMs, startMs, endMs);
      if (nextActive === active) continue;

      if (active && segmentStart !== null && atMs > segmentStart) {
        segments.push({ startMs: segmentStart, endMs: atMs });
      }

      active = nextActive;
      segmentStart = active ? atMs : null;
    }

    if (active && segmentStart !== null && endMs > segmentStart) {
      segments.push({ startMs: segmentStart, endMs });
    }

    return {
      outputId,
      label: output?.name ?? outputId,
      kind: output?.kind ?? "SPARE",
      segments
    };
  });
}
