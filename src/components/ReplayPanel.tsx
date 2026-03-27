import { startTransition, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { averageTelemetryWindowCenteredAt } from "@shared/logic";
import {
  applyReplayForceAdjustments,
  buildReplayOutputLanes,
  clipReplayTelemetry,
  filterReplayHistoryWindow,
  pickReplayPointAtOrBefore,
  type ReplayForceAdjustments
} from "@shared/replay";
import type {
  FaultEvent,
  ImportReplayResult,
  LogicalOutputConfig,
  ReplayData,
  StandConfig,
  StandMode
} from "@shared/types";
import {
  buildTelemetryMetricDefs,
  computeRange,
  type MetricDef,
  type MetricKey,
  type TelemetryMetricMode
} from "./telemetryMetrics";
import { TelemetryPlotGrid } from "./TelemetryPlotGrid";

interface ReplayPanelProps {
  config: StandConfig;
  mode: StandMode;
  busy: boolean;
  appError: string;
  onImportReplay: () => Promise<ImportReplayResult>;
  onGetReplayData: (replayId: string) => Promise<ReplayData>;
}

interface ReplayTimelineItem {
  tsMs: number;
  kind: string;
  detail: string;
  message: string;
  tone: "event" | "warn" | "fault";
}

interface ReplayHoverState {
  tsMs: number;
}

interface ReplayClipBounds {
  startMs: number;
  endMs: number;
}

const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;
const CALIBRATION_CAPTURE_WINDOWS = [250, 500, 1000, 2000, 5000] as const;
const DEFAULT_OVERVIEW_METRICS: MetricKey[] = ["p9", "p8", "p1", "forceN", "tc1C"];
const DEFAULT_FORCE_ADJUSTMENTS: ReplayForceAdjustments = {
  calibrationSource: "RAW",
  calibrationEnabled: false,
  rawLow: 0,
  rawHigh: 1,
  valueHigh: 100
};
const OVERVIEW_WIDTH = 1180;
const OVERVIEW_LABEL_GUTTER = 176;
const OVERVIEW_PLOT_HEIGHT = 210;
const OVERVIEW_LANE_HEIGHT = 18;
const OVERVIEW_LANE_GAP = 8;
const MIN_CLIP_MS = 100;

interface ReplayNumericFieldProps {
  label: string;
  value: number;
  step: string;
  onCommit: (value: number) => void;
}

function finite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeClipBounds(
  requestedStartMs: number,
  requestedEndMs: number,
  fullStartMs: number,
  fullEndMs: number
): ReplayClipBounds {
  if (fullEndMs <= fullStartMs) {
    return { startMs: fullStartMs, endMs: fullEndMs };
  }

  let startMs = Math.min(fullEndMs, Math.max(fullStartMs, requestedStartMs));
  let endMs = Math.min(fullEndMs, Math.max(fullStartMs, requestedEndMs));

  if (endMs - startMs < MIN_CLIP_MS) {
    if (endMs >= fullEndMs) {
      startMs = Math.max(fullStartMs, fullEndMs - MIN_CLIP_MS);
      endMs = fullEndMs;
    } else {
      endMs = Math.min(fullEndMs, startMs + MIN_CLIP_MS);
    }
  }

  return { startMs, endMs };
}

function formatReplayOffset(tsMs: number, startMs: number): string {
  return `T+${(Math.max(0, tsMs - startMs) / 1000).toFixed(2)} s`;
}

function formatMetricValue(metric: MetricDef | undefined, point: ReplayData["telemetry"][number] | null): string {
  if (!metric || !point) return "--";
  const value = metric.valueAt(point);
  if (!finite(value)) return "--";
  return `${value.toFixed(metric.decimals)} ${metric.unit}`;
}

function outputLaneTone(output: LogicalOutputConfig | undefined): string {
  if (output?.kind === "SPARK") return "#ffb163";
  if (output?.kind === "VALVE") return "#7da8ff";
  return "#84d18a";
}

function buildOverviewPath(
  telemetry: ReplayData["telemetry"],
  metric: MetricDef,
  startMs: number,
  endMs: number,
  width: number,
  height: number
): string {
  const values = telemetry.map((point) => metric.valueAt(point));
  const range = computeRange(values);
  if (!range || telemetry.length < 2) return "";

  const timeSpan = Math.max(1, endMs - startMs);
  const valueSpan = range.max - range.min || 1;
  let path = "";
  let penDown = false;

  for (const point of telemetry) {
    const value = metric.valueAt(point);
    if (!finite(value)) {
      penDown = false;
      continue;
    }

    const x = ((point.timestampMs - startMs) / timeSpan) * width;
    const y = height - ((value - range.min) / valueSpan) * height;
    path += `${penDown ? " L " : " M "}${x.toFixed(2)} ${y.toFixed(2)}`;
    penDown = true;
  }

  return path.trim();
}

function laneActiveAtCursor(
  lane: ReturnType<typeof buildReplayOutputLanes>[number],
  cursorMs: number
): boolean {
  return lane.segments.some((segment) => cursorMs >= segment.startMs && cursorMs < segment.endMs);
}

function faultToTimelineItem(fault: FaultEvent): ReplayTimelineItem {
  return {
    tsMs: fault.timestampMs,
    kind: fault.level,
    detail: fault.source,
    message: fault.message,
    tone: fault.level === "WARN" ? "warn" : "fault"
  };
}

function secondsFromStart(tsMs: number, startMs: number): string {
  return ((tsMs - startMs) / 1000).toFixed(2);
}

function formatEditableNumber(value: number, decimals = 3): string {
  if (!Number.isFinite(value)) return "0";
  return Number(value.toFixed(decimals)).toString();
}

function ReplayNumericField(props: ReplayNumericFieldProps): JSX.Element {
  const [draft, setDraft] = useState(() => formatEditableNumber(props.value));

  useEffect(() => {
    setDraft(formatEditableNumber(props.value));
  }, [props.value]);

  const commit = (): void => {
    const parsed = Number.parseFloat(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(formatEditableNumber(props.value));
      return;
    }
    props.onCommit(parsed);
  };

  return (
    <label className="replay-form-field">
      <span>{props.label}</span>
      <input
        type="number"
        step={props.step}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(formatEditableNumber(props.value));
            event.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}

function deriveReplayForceDefaults(telemetry: ReplayData["telemetry"]): ReplayForceAdjustments {
  const rawValues = telemetry
    .map((point) => point.forceRaw)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const recordedValues = telemetry
    .map((point) => point.forceN)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));

  const rawLow = rawValues.length > 0 ? Math.min(...rawValues) : DEFAULT_FORCE_ADJUSTMENTS.rawLow;
  const rawHighCandidate = rawValues.length > 0 ? Math.max(...rawValues) : DEFAULT_FORCE_ADJUSTMENTS.rawHigh;
  const rawHigh =
    rawHighCandidate > rawLow ? rawHighCandidate : rawLow + 1;
  const valueHighCandidate =
    recordedValues.length > 0 ? Math.max(...recordedValues.map((value) => Math.abs(value))) : DEFAULT_FORCE_ADJUSTMENTS.valueHigh;
  const valueHigh =
    valueHighCandidate > 0 ? valueHighCandidate : DEFAULT_FORCE_ADJUSTMENTS.valueHigh;

  return {
    ...DEFAULT_FORCE_ADJUSTMENTS,
    rawLow,
    rawHigh,
    valueHigh
  };
}

export function ReplayPanel(props: ReplayPanelProps): JSX.Element {
  const [replayId, setReplayId] = useState<string | null>(null);
  const [replayData, setReplayData] = useState<ReplayData | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [cursorMs, setCursorMs] = useState(0);
  const deferredCursorMs = useDeferredValue(cursorMs);
  const [windowSec, setWindowSec] = useState(10);
  const [gridResetSignal, setGridResetSignal] = useState(0);
  const [visibleMetricKeys, setVisibleMetricKeys] = useState<MetricKey[]>(DEFAULT_OVERVIEW_METRICS);
  const [visibleOutputIds, setVisibleOutputIds] = useState<string[]>([]);
  const [clipStartMs, setClipStartMs] = useState(0);
  const [clipEndMs, setClipEndMs] = useState(0);
  const [telemetryMetricMode, setTelemetryMetricMode] = useState<TelemetryMetricMode>("CALIBRATED");
  const [forceAdjustments, setForceAdjustments] = useState<ReplayForceAdjustments>(DEFAULT_FORCE_ADJUSTMENTS);
  const [calibrationExpanded, setCalibrationExpanded] = useState(false);
  const [calibrationCaptureWindowMs, setCalibrationCaptureWindowMs] = useState<number>(1000);
  const [hoverState, setHoverState] = useState<ReplayHoverState | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number | null>(null);
  const overviewRef = useRef<HTMLDivElement | null>(null);
  const replayPanelRef = useRef<HTMLElement | null>(null);

  const safeLocked = props.mode !== "SAFE";
  const fullStartMs = replayData?.index.startedAtMs ?? 0;
  const fullEndMs = replayData?.index.stoppedAtMs ?? fullStartMs;
  const clipBounds = useMemo(
    () => normalizeClipBounds(clipStartMs || fullStartMs, clipEndMs || fullEndMs, fullStartMs, fullEndMs),
    [clipEndMs, clipStartMs, fullEndMs, fullStartMs]
  );
  const startMs = clipBounds.startMs;
  const endMs = clipBounds.endMs;
  const durationMs = Math.max(1, endMs - startMs);
  const overviewPlotWidth = OVERVIEW_WIDTH - OVERVIEW_LABEL_GUTTER - 16;

  useEffect(() => {
    if (safeLocked) {
      setIsPlaying(false);
    }
  }, [safeLocked]);

  useEffect(() => {
    if (!isPlaying) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && replayPanelRef.current?.contains(active)) {
      active.blur();
    }
  }, [isPlaying]);

  useEffect(() => {
    if (!replayData) return;
    if (cursorMs < startMs) {
      setCursorMs(startMs);
    } else if (cursorMs > endMs) {
      setCursorMs(endMs);
    }
  }, [cursorMs, endMs, replayData, startMs]);

  useEffect(() => {
    if (!isPlaying || !replayData || safeLocked) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTickRef.current = null;
      return;
    }

    const tick = (now: number) => {
      const last = lastTickRef.current ?? now;
      lastTickRef.current = now;
      const delta = now - last;
      startTransition(() => {
        setCursorMs((prev) => {
          const next = Math.min(endMs, prev + delta * speed);
          if (next >= endMs) {
            setIsPlaying(false);
          }
          return next;
        });
      });
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTickRef.current = null;
    };
  }, [endMs, isPlaying, replayData, safeLocked, speed]);

  const metricsByKey = useMemo(() => {
    const defs = buildTelemetryMetricDefs(props.config, telemetryMetricMode);
    return new Map(defs.map((metric) => [metric.key, metric]));
  }, [props.config, telemetryMetricMode]);

  const clippedTelemetry = useMemo(() => {
    if (!replayData) return [];
    return clipReplayTelemetry(replayData.telemetry, startMs, endMs);
  }, [endMs, replayData, startMs]);

  const replayTelemetry = useMemo(() => {
    return applyReplayForceAdjustments(clippedTelemetry, forceAdjustments);
  }, [clippedTelemetry, forceAdjustments]);

  const outputLanes = useMemo(() => {
    if (!replayData) return [];
    return buildReplayOutputLanes(replayData.outputs, replayData.events, startMs, endMs);
  }, [endMs, replayData, startMs]);

  useEffect(() => {
    if (!replayData) {
      setVisibleOutputIds([]);
      return;
    }

    const activeIds = outputLanes.filter((lane) => lane.segments.length > 0).map((lane) => lane.outputId);
    setVisibleOutputIds((prev) => {
      if (prev.length === 0) {
        return activeIds.length > 0 ? activeIds : replayData.outputs.map((output) => output.id);
      }
      const available = new Set(outputLanes.map((lane) => lane.outputId));
      const filtered = prev.filter((outputId) => available.has(outputId));
      return filtered.length > 0 ? filtered : activeIds.length > 0 ? activeIds : replayData.outputs.map((output) => output.id);
    });
  }, [outputLanes, replayData]);

  useEffect(() => {
    if (!replayData) {
      setClipStartMs(0);
      setClipEndMs(0);
      setVisibleMetricKeys(DEFAULT_OVERVIEW_METRICS);
      setTelemetryMetricMode("CALIBRATED");
      setForceAdjustments(DEFAULT_FORCE_ADJUSTMENTS);
      setHoverState(null);
      return;
    }

    setClipStartMs(replayData.index.startedAtMs);
    setClipEndMs(replayData.index.stoppedAtMs);
    setVisibleMetricKeys(DEFAULT_OVERVIEW_METRICS);
    setTelemetryMetricMode("CALIBRATED");
    setForceAdjustments(deriveReplayForceDefaults(replayData.telemetry));
    setCalibrationCaptureWindowMs(1000);
    setGridResetSignal((prev) => prev + 1);
  }, [replayId, replayData]);

  const currentPoint = useMemo(() => {
    if (replayTelemetry.length === 0) return null;
    return pickReplayPointAtOrBefore(replayTelemetry, deferredCursorMs);
  }, [deferredCursorMs, replayTelemetry]);

  const sourcePointAtCursor = useMemo(() => {
    if (clippedTelemetry.length === 0) return null;
    return pickReplayPointAtOrBefore(clippedTelemetry, deferredCursorMs);
  }, [clippedTelemetry, deferredCursorMs]);

  const replayWindowHistory = useMemo(() => {
    if (replayTelemetry.length === 0) return [];
    return filterReplayHistoryWindow(replayTelemetry, deferredCursorMs, windowSec);
  }, [deferredCursorMs, replayTelemetry, windowSec]);

  const visibleMetrics = useMemo(() => {
    return visibleMetricKeys
      .map((metricKey) => metricsByKey.get(metricKey))
      .filter((metric): metric is MetricDef => Boolean(metric));
  }, [metricsByKey, visibleMetricKeys]);

  const visibleOutputLanes = useMemo(() => {
    const visibleIds = new Set(visibleOutputIds);
    return outputLanes.filter((lane) => visibleIds.has(lane.outputId));
  }, [outputLanes, visibleOutputIds]);

  const timelineItems = useMemo(() => {
    if (!replayData) return [];

    const eventItems: ReplayTimelineItem[] = replayData.events
      .filter((event) => event.tsMs >= startMs && event.tsMs <= deferredCursorMs)
      .map((event) => ({
        tsMs: event.tsMs,
        kind: event.kind,
        detail: event.outputId || event.status || event.mode || event.source,
        message: event.message || event.stepName || event.stepId || "-",
        tone: "event"
      }));

    const faultItems = replayData.faults
      .filter((fault) => fault.timestampMs >= startMs && fault.timestampMs <= deferredCursorMs)
      .map(faultToTimelineItem);

    return [...eventItems, ...faultItems]
      .sort((left, right) => right.tsMs - left.tsMs)
      .slice(0, 12);
  }, [deferredCursorMs, replayData, startMs]);

  const activeOutputs = useMemo(() => {
    return outputLanes.filter((lane) => laneActiveAtCursor(lane, deferredCursorMs)).map((lane) => lane.label);
  }, [deferredCursorMs, outputLanes]);

  const hoverPoint = useMemo(() => {
    if (!hoverState || replayTelemetry.length === 0) return null;
    return pickReplayPointAtOrBefore(replayTelemetry, hoverState.tsMs);
  }, [hoverState, replayTelemetry]);

  const hoverOutputs = useMemo(() => {
    if (!hoverState) return [];
    return outputLanes.filter((lane) => laneActiveAtCursor(lane, hoverState.tsMs)).map((lane) => lane.label);
  }, [hoverState, outputLanes]);

  const handleImport = async (): Promise<void> => {
    if (safeLocked) return;

    setLoading(true);
    setMessage("");

    try {
      const imported = await props.onImportReplay();
      if (!imported.ok) {
        if (imported.error && imported.error !== "Cancelled") {
          setMessage(imported.error);
        }
        return;
      }

      const id = imported.replayId;
      const data = await props.onGetReplayData(id);
      setReplayId(id);
      setReplayData(data);
      setCursorMs(data.index.startedAtMs);
      setIsPlaying(false);
      setClipStartMs(data.index.startedAtMs);
      setClipEndMs(data.index.stoppedAtMs);
      setHoverState(null);
      setMessage(`Loaded replay ${data.index.recordingId}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const mapClientXToReplayMs = (clientX: number): number | null => {
    const element = overviewRef.current;
    if (!element) return null;

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0) return null;

    const xRatio = (clientX - rect.left) / rect.width;
    const usableStart = OVERVIEW_LABEL_GUTTER / OVERVIEW_WIDTH;
    const usableEnd = (OVERVIEW_LABEL_GUTTER + overviewPlotWidth) / OVERVIEW_WIDTH;
    const usableRatio = (xRatio - usableStart) / (usableEnd - usableStart);
    const clamped = Math.min(1, Math.max(0, usableRatio));
    return startMs + clamped * durationMs;
  };

  const handleOverviewMove = (clientX: number): void => {
    const nextMs = mapClientXToReplayMs(clientX);
    if (nextMs === null) return;
    setHoverState({ tsMs: nextMs });
  };

  const handleOverviewScrub = (clientX: number): void => {
    if (!replayData || safeLocked) return;
    const nextMs = mapClientXToReplayMs(clientX);
    if (nextMs === null) return;
    startTransition(() => {
      setCursorMs(nextMs);
    });
  };

  const summaryMetrics = useMemo(() => {
    return [
      {
        label: metricsByKey.get("p9")?.label ?? "Tank Pressure 1",
        value: formatMetricValue(metricsByKey.get("p9"), currentPoint)
      },
      {
        label: metricsByKey.get("p8")?.label ?? "Tank Pressure 2",
        value: formatMetricValue(metricsByKey.get("p8"), currentPoint)
      },
      {
        label: metricsByKey.get("forceN")?.label ?? "Thrust",
        value: formatMetricValue(metricsByKey.get("forceN"), currentPoint)
      },
      {
        label: metricsByKey.get("tc1C")?.label ?? "Temperature",
        value: formatMetricValue(metricsByKey.get("tc1C"), currentPoint)
      }
    ];
  }, [currentPoint, metricsByKey]);

  const toggleMetric = (metricKey: MetricKey): void => {
    setVisibleMetricKeys((prev) => {
      if (prev.includes(metricKey)) {
        return prev.length === 1 ? prev : prev.filter((key) => key !== metricKey);
      }
      return [...prev, metricKey];
    });
  };

  const toggleOutput = (outputId: string): void => {
    setVisibleOutputIds((prev) => {
      if (prev.includes(outputId)) {
        return prev.length === 1 ? prev : prev.filter((id) => id !== outputId);
      }
      return [...prev, outputId];
    });
  };

  const updateForceAdjustments = (patch: Partial<ReplayForceAdjustments>): void => {
    setForceAdjustments((prev) => ({
      ...prev,
      ...patch
    }));
  };

  const selectedSourceAtCursor = useMemo(() => {
    if (!sourcePointAtCursor) return null;
    if (forceAdjustments.calibrationSource === "RAW") {
      return typeof sourcePointAtCursor.forceRaw === "number" && Number.isFinite(sourcePointAtCursor.forceRaw)
        ? sourcePointAtCursor.forceRaw
        : sourcePointAtCursor.forceN;
    }
    return sourcePointAtCursor.forceN;
  }, [forceAdjustments.calibrationSource, sourcePointAtCursor]);

  const calibrationSourceUnit = forceAdjustments.calibrationSource === "RAW" ? "counts" : "N";
  const calibrationSourceDecimals = forceAdjustments.calibrationSource === "RAW" ? 1 : 2;

  const averagedSourceAtCursor = useMemo(() => {
    if (clippedTelemetry.length === 0) return null;
    return averageTelemetryWindowCenteredAt(
      clippedTelemetry,
      deferredCursorMs,
      calibrationCaptureWindowMs,
      (point) => {
        if (forceAdjustments.calibrationSource === "RAW") {
          if (typeof point.forceRaw === "number" && Number.isFinite(point.forceRaw)) {
            return point.forceRaw;
          }
          return point.forceN;
        }
        return point.forceN;
      }
    );
  }, [calibrationCaptureWindowMs, clippedTelemetry, deferredCursorMs, forceAdjustments.calibrationSource]);

  const updateClipStartSeconds = (raw: string): void => {
    const seconds = Number.parseFloat(raw);
    if (!Number.isFinite(seconds)) return;
    setClipStartMs(fullStartMs + seconds * 1000);
  };

  const updateClipEndSeconds = (raw: string): void => {
    const seconds = Number.parseFloat(raw);
    if (!Number.isFinite(seconds)) return;
    setClipEndMs(fullStartMs + seconds * 1000);
  };

  const overviewLaneHeight =
    visibleOutputLanes.length > 0
      ? visibleOutputLanes.length * (OVERVIEW_LANE_HEIGHT + OVERVIEW_LANE_GAP) - OVERVIEW_LANE_GAP
      : OVERVIEW_LANE_HEIGHT;
  const overviewHeight = OVERVIEW_PLOT_HEIGHT + 36 + overviewLaneHeight + 12;
  const playheadX = OVERVIEW_LABEL_GUTTER + ((cursorMs - startMs) / durationMs) * overviewPlotWidth;

  return (
    <section ref={replayPanelRef} className="panel replay-panel">
      <div className="section-title-row">
        <h2>Replay</h2>
        <p>{safeLocked ? "Replay controls available only in SAFE mode" : "Import a recording and scrub it like live telemetry"}</p>
      </div>

      <div className="replay-toolbar">
        <button type="button" disabled={props.busy || loading || safeLocked} onClick={() => void handleImport()}>
          Import Replay
        </button>
        <button
          type="button"
          disabled={!replayData || safeLocked}
          onClick={() => startTransition(() => setCursorMs(startMs))}
        >
          Restart
        </button>
        <button
          type="button"
          disabled={!replayData || safeLocked}
          onClick={() => setIsPlaying((prev) => !prev)}
        >
          {isPlaying ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          disabled={!replayData || safeLocked}
          onClick={() => startTransition(() => setCursorMs((prev) => Math.max(startMs, prev - 5000)))}
        >
          -5s
        </button>
        <button
          type="button"
          disabled={!replayData || safeLocked}
          onClick={() => startTransition(() => setCursorMs((prev) => Math.min(endMs, prev + 5000)))}
        >
          +5s
        </button>

        <label className="replay-speed">
          Speed
          <select
            disabled={!replayData || safeLocked}
            value={String(speed)}
            onChange={(event) => setSpeed(Number.parseFloat(event.target.value))}
          >
            {SPEED_OPTIONS.map((opt) => (
              <option key={opt} value={String(opt)}>
                {opt}x
              </option>
            ))}
          </select>
        </label>

        <span className="status-chip">{replayId ? `Replay ${replayId}` : "No replay loaded"}</span>
      </div>

      {replayData ? (
        <>
          <label className="replay-slider">
            Timeline
            <input
              type="range"
              min={startMs}
              max={endMs}
              step={20}
              value={Math.min(endMs, Math.max(startMs, cursorMs))}
              onChange={(event) =>
                startTransition(() => setCursorMs(Number.parseInt(event.target.value, 10) || startMs))
              }
              disabled={safeLocked}
            />
            <span className="muted">
              {formatReplayOffset(cursorMs, startMs)} / {(durationMs / 1000).toFixed(2)} s clip
            </span>
          </label>

          <article className="plot-card replay-controls-card">
            <div className="replay-controls-section">
              <p>Playback Clip</p>
              <div className="replay-form-grid">
                <label className="replay-form-field">
                  <span>Clip Start (s)</span>
                  <input
                    type="number"
                    step="0.1"
                    value={secondsFromStart(startMs, fullStartMs)}
                    onChange={(event) => updateClipStartSeconds(event.target.value)}
                    disabled={safeLocked}
                  />
                </label>
                <label className="replay-form-field">
                  <span>Clip End (s)</span>
                  <input
                    type="number"
                    step="0.1"
                    value={secondsFromStart(endMs, fullStartMs)}
                    onChange={(event) => updateClipEndSeconds(event.target.value)}
                    disabled={safeLocked}
                  />
                </label>
              </div>
              <div className="replay-inline-actions">
                <button type="button" disabled={safeLocked} onClick={() => setClipStartMs(cursorMs)}>
                  Set Start @ Cursor
                </button>
                <button type="button" disabled={safeLocked} onClick={() => setClipEndMs(cursorMs)}>
                  Set End @ Cursor
                </button>
                <button
                  type="button"
                  disabled={safeLocked}
                  onClick={() => {
                    setClipStartMs(fullStartMs);
                    setClipEndMs(fullEndMs);
                  }}
                >
                  Reset Clip
                </button>
                <span className="muted">Clip contains {replayTelemetry.length} samples</span>
              </div>
            </div>

            <div className="replay-controls-section">
              <div className="replay-accordion">
                <button
                  type="button"
                  className="replay-accordion-toggle"
                  onClick={() => setCalibrationExpanded((prev) => !prev)}
                  aria-expanded={calibrationExpanded}
                >
                  <span>Replay Load Cell Calibration</span>
                  <span>{calibrationExpanded ? "Hide" : "Show"}</span>
                </button>

                {calibrationExpanded ? (
                  <div className="replay-accordion-body">
                    <div className="replay-form-grid replay-form-grid-thrust">
                      <label className="replay-form-field">
                        <span>Telemetry View</span>
                        <select
                          value={telemetryMetricMode}
                          onChange={(event) =>
                            setTelemetryMetricMode(event.target.value === "RAW" ? "RAW" : "CALIBRATED")
                          }
                        >
                          <option value="CALIBRATED">Calibrated</option>
                          <option value="RAW">Raw</option>
                        </select>
                      </label>
                      <label className="replay-form-field">
                        <span>Calibration Source</span>
                        <select
                          value={forceAdjustments.calibrationSource}
                          onChange={(event) =>
                            updateForceAdjustments({
                              calibrationSource: event.target.value === "RAW" ? "RAW" : "RECORDED"
                            })
                          }
                        >
                          <option value="RAW">Raw Counts</option>
                          <option value="RECORDED">Recorded Thrust (N)</option>
                        </select>
                      </label>
                      <label className="replay-form-field replay-form-check">
                        <span>Calibration</span>
                        <span className="inline-check">
                          <input
                            type="checkbox"
                            checked={forceAdjustments.calibrationEnabled}
                            onChange={(event) => updateForceAdjustments({ calibrationEnabled: event.target.checked })}
                          />
                          Enable replay calibration
                        </span>
                      </label>
                      <label className="replay-form-field">
                        <span>Capture Window</span>
                        <select
                          value={String(calibrationCaptureWindowMs)}
                          onChange={(event) =>
                            setCalibrationCaptureWindowMs(Number.parseInt(event.target.value, 10) || 1000)
                          }
                        >
                          {CALIBRATION_CAPTURE_WINDOWS.map((windowMs) => (
                            <option key={windowMs} value={String(windowMs)}>
                              {windowMs} ms
                            </option>
                          ))}
                        </select>
                      </label>
                      <ReplayNumericField
                        label={forceAdjustments.calibrationSource === "RAW" ? "Zero Counts" : "Zero Source"}
                        value={forceAdjustments.rawLow}
                        step={forceAdjustments.calibrationSource === "RAW" ? "0.1" : "0.001"}
                        onCommit={(value) => updateForceAdjustments({ rawLow: value })}
                      />
                      <ReplayNumericField
                        label={forceAdjustments.calibrationSource === "RAW" ? "Reference Counts" : "Reference Source"}
                        value={forceAdjustments.rawHigh}
                        step={forceAdjustments.calibrationSource === "RAW" ? "0.1" : "0.001"}
                        onCommit={(value) => updateForceAdjustments({ rawHigh: value })}
                      />
                      <ReplayNumericField
                        label="Calibrated Max (N)"
                        value={forceAdjustments.valueHigh}
                        step="0.1"
                        onCommit={(value) => updateForceAdjustments({ valueHigh: value })}
                      />
                      <div className="replay-form-field replay-form-readout">
                        <span>Source @ Cursor</span>
                        <strong>
                          {selectedSourceAtCursor === null
                            ? "--"
                            : `${selectedSourceAtCursor.toFixed(calibrationSourceDecimals)} ${calibrationSourceUnit}`}
                        </strong>
                      </div>
                      <div className="replay-form-field replay-form-readout">
                        <span>Avg Source @ Cursor</span>
                        <strong>
                          {averagedSourceAtCursor === null
                            ? "--"
                            : `${averagedSourceAtCursor.toFixed(calibrationSourceDecimals)} ${calibrationSourceUnit}`}
                        </strong>
                      </div>
                    </div>
                    <div className="replay-inline-actions">
                      <button
                        type="button"
                        disabled={averagedSourceAtCursor === null}
                        onClick={() => {
                          if (averagedSourceAtCursor === null) return;
                          updateForceAdjustments({ rawLow: averagedSourceAtCursor });
                        }}
                      >
                        Set Zero Avg @ Cursor
                      </button>
                      <button
                        type="button"
                        disabled={averagedSourceAtCursor === null}
                        onClick={() => {
                          if (averagedSourceAtCursor === null) return;
                          updateForceAdjustments({ rawHigh: averagedSourceAtCursor });
                        }}
                      >
                        Set Max Avg @ Cursor
                      </button>
                      <button
                        type="button"
                        onClick={() => setForceAdjustments(deriveReplayForceDefaults(replayData.telemetry))}
                      >
                        Reset Calibration
                      </button>
                      <span className="muted">
                        Raw source here is the recorded load-cell counts/source units, not volts. Calibration maps the averaged selected source window into 0..max N.
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </article>

          <article className="plot-card replay-overview-card">
            <div className="replay-overview-head">
              <div className="replay-overview-copy">
                <p>Replay Overview</p>
                <span className="muted">
                  Hover for a live legend. Drag or click the chart to scrub. Telemetry traces are normalized to share one axis.
                </span>
              </div>
              <div className="replay-overview-meta">
                <span>{replayTelemetry.length} samples in clip</span>
                <span>{visibleOutputLanes.length} lanes visible</span>
                <span>{activeOutputs.length > 0 ? activeOutputs.join(", ") : "All outputs idle at cursor"}</span>
              </div>
            </div>

            <div className="replay-toggle-groups">
              <div className="replay-toggle-group">
                <span>Signals</span>
                {Array.from(metricsByKey.values()).map((metric) => {
                  const active = visibleMetricKeys.includes(metric.key);
                  return (
                    <button
                      type="button"
                      key={metric.key}
                      className={`replay-toggle-chip ${active ? "active" : ""}`}
                      onClick={() => toggleMetric(metric.key)}
                      style={active ? { borderColor: metric.color, color: metric.color } : undefined}
                    >
                      {metric.label}
                    </button>
                  );
                })}
              </div>

              <div className="replay-toggle-group">
                <span>Outputs</span>
                {outputLanes.map((lane) => {
                  const output = replayData.outputs.find((candidate) => candidate.id === lane.outputId);
                  const active = visibleOutputIds.includes(lane.outputId);
                  const tone = outputLaneTone(output);
                  return (
                    <button
                      type="button"
                      key={lane.outputId}
                      className={`replay-toggle-chip ${active ? "active" : ""}`}
                      onClick={() => toggleOutput(lane.outputId)}
                      style={active ? { borderColor: tone, color: tone } : undefined}
                    >
                      {lane.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              ref={overviewRef}
              className="replay-overview-canvas"
              onClick={(event) => handleOverviewScrub(event.clientX)}
              onMouseMove={(event) => {
                handleOverviewMove(event.clientX);
                if ((event.buttons & 1) === 1) {
                  handleOverviewScrub(event.clientX);
                }
              }}
              onMouseLeave={() => setHoverState(null)}
            >
              <svg viewBox={`0 0 ${OVERVIEW_WIDTH} ${overviewHeight}`} preserveAspectRatio="none" role="img" aria-label="Replay overview">
                {Array.from({ length: 5 }).map((_, index) => {
                  const y = (index / 4) * OVERVIEW_PLOT_HEIGHT;
                  return (
                    <line
                      key={`overview_grid_${index}`}
                      x1={OVERVIEW_LABEL_GUTTER}
                      y1={y}
                      x2={OVERVIEW_WIDTH}
                      y2={y}
                      className="plot-grid-line"
                    />
                  );
                })}

                {visibleMetrics.map((metric) => {
                  const path = buildOverviewPath(
                    replayTelemetry,
                    metric,
                    startMs,
                    endMs,
                    overviewPlotWidth,
                    OVERVIEW_PLOT_HEIGHT
                  );
                  if (!path) return null;
                  return (
                    <path
                      key={`overview_metric_${metric.key}`}
                      d={path}
                      className="telemetry-line replay-overview-line"
                      style={{
                        stroke: metric.color,
                        transform: `translate(${OVERVIEW_LABEL_GUTTER}px, 0px)`
                      }}
                    />
                  );
                })}

                {visibleOutputLanes.length > 0 ? (
                  visibleOutputLanes.map((lane, index) => {
                    const output = replayData.outputs.find((candidate) => candidate.id === lane.outputId);
                    const laneY = OVERVIEW_PLOT_HEIGHT + 28 + index * (OVERVIEW_LANE_HEIGHT + OVERVIEW_LANE_GAP);
                    const tone = outputLaneTone(output);
                    return (
                      <g key={`overview_lane_${lane.outputId}`}>
                        <text x={8} y={laneY + 12} className="replay-overview-label">
                          {lane.label}
                        </text>
                        <rect
                          x={OVERVIEW_LABEL_GUTTER}
                          y={laneY}
                          width={overviewPlotWidth}
                          height={OVERVIEW_LANE_HEIGHT}
                          rx={4}
                          className="replay-overview-lane-track"
                        />
                        {lane.segments.map((segment, segmentIndex) => {
                          const x1 =
                            OVERVIEW_LABEL_GUTTER + ((segment.startMs - startMs) / durationMs) * overviewPlotWidth;
                          const x2 =
                            OVERVIEW_LABEL_GUTTER + ((segment.endMs - startMs) / durationMs) * overviewPlotWidth;
                          return (
                            <rect
                              key={`${lane.outputId}_${segmentIndex}`}
                              x={x1}
                              y={laneY}
                              width={Math.max(2, x2 - x1)}
                              height={OVERVIEW_LANE_HEIGHT}
                              rx={4}
                              style={{ fill: tone }}
                              className="replay-overview-lane-segment"
                            />
                          );
                        })}
                      </g>
                    );
                  })
                ) : (
                  <text
                    x={8}
                    y={OVERVIEW_PLOT_HEIGHT + 44}
                    className="replay-overview-label replay-overview-empty"
                  >
                    No output lanes selected.
                  </text>
                )}

                <line
                  x1={playheadX}
                  y1={0}
                  x2={playheadX}
                  y2={overviewHeight}
                  className="replay-playhead-line"
                />
              </svg>

              {hoverState ? (
                <div className="replay-hover-card">
                  <strong>{formatReplayOffset(hoverState.tsMs, startMs)}</strong>
                  {visibleMetrics.map((metric) => (
                    <div key={`hover_${metric.key}`} className="replay-hover-row">
                      <span>{metric.label}</span>
                      <strong>{formatMetricValue(metric, hoverPoint)}</strong>
                    </div>
                  ))}
                  <div className="replay-hover-row replay-hover-row-multiline">
                    <span>Active Outputs</span>
                    <strong>{hoverOutputs.length > 0 ? hoverOutputs.join(", ") : "None"}</strong>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="replay-overview-foot">
              <span>{formatReplayOffset(cursorMs, startMs)}</span>
              <span>{visibleMetrics.length} telemetry traces visible</span>
              <span>{visibleOutputLanes.length} output lanes visible</span>
            </div>
          </article>

          <div className="replay-layout">
            <section className="panel replay-grid-panel">
              <div className="section-title-row replay-grid-head">
                <h2>Replay Telemetry</h2>
                <div className="telemetry-head-controls">
                  <label className="telemetry-window-control">
                    Window
                    <select
                      value={String(windowSec)}
                      onChange={(event) => setWindowSec(Number.parseInt(event.target.value, 10))}
                    >
                      <option value="10">10s</option>
                      <option value="20">20s</option>
                      <option value="30">30s</option>
                      <option value="0">All</option>
                    </select>
                  </label>

                  <button
                    type="button"
                    className="telemetry-layout-btn"
                    onClick={() => setGridResetSignal((prev) => prev + 1)}
                  >
                    Equal Size
                  </button>
                </div>
              </div>

              <TelemetryPlotGrid
                config={props.config}
                telemetry={currentPoint}
                history={replayWindowHistory}
                metricMode={telemetryMetricMode}
                maxRenderPoints={null}
                resetSignal={gridResetSignal}
              />
            </section>

            <div className="replay-side-stack">
              <article className="plot-card replay-side">
                <p>Current Sample</p>
                <div className="replay-summary-list">
                  <div className="replay-summary-row">
                    <span>Cursor</span>
                    <strong>{formatReplayOffset(cursorMs, startMs)}</strong>
                  </div>
                  {summaryMetrics.map((item) => (
                    <div key={item.label} className="replay-summary-row">
                      <span>{item.label}</span>
                      <strong>{item.value}</strong>
                    </div>
                  ))}
                  <div className="replay-summary-row replay-summary-row-multiline">
                    <span>Active Outputs</span>
                    <strong>{activeOutputs.length > 0 ? activeOutputs.join(", ") : "None"}</strong>
                  </div>
                </div>
              </article>

              <article className="plot-card replay-side">
                <p>Recent Timeline</p>
                <div className="fault-list replay-events">
                  {timelineItems.length === 0 ? <p className="muted">No events up to cursor.</p> : null}
                  {timelineItems.map((item, index) => (
                    <div key={`${item.tsMs}_${index}`} className={`fault-item replay-timeline-item ${item.tone}`}>
                      <span>{formatReplayOffset(item.tsMs, startMs)}</span>
                      <strong>{item.kind}</strong>
                      <span>{item.detail}</span>
                      <p>{item.message}</p>
                    </div>
                  ))}
                </div>
              </article>
            </div>
          </div>
        </>
      ) : (
        <article className="plot-card replay-empty-card">
          <p>Replay workspace</p>
          <span className="muted">Import a recording in SAFE mode to inspect playback, telemetry cards, and valve state lanes.</span>
        </article>
      )}

      <div className="port-status">
        <p className="muted">{message || props.appError || ""}</p>
      </div>
    </section>
  );
}
