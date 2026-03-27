import { useEffect, useMemo, useState } from "react";
import type { StandConfig, TelemetryPoint } from "@shared/types";
import {
  buildTelemetryMetricDefs,
  computeRange,
  DEFAULT_TELEMETRY_LAYOUT,
  DEFAULT_TELEMETRY_METRICS,
  downsampleForRender,
  findLatestFinite,
  linePath,
  type TelemetryMetricMode
} from "./telemetryMetrics";

interface TelemetryPlotGridProps {
  config: StandConfig;
  telemetry: TelemetryPoint | null;
  history: TelemetryPoint[];
  metricMode?: TelemetryMetricMode;
  maxRenderPoints?: number | null;
  resetSignal?: number;
}

const MAX_RENDER_POINTS = 300;
const CHART_WIDTH = 320;
const CHART_HEIGHT = 92;

export function TelemetryPlotGrid(props: TelemetryPlotGridProps): JSX.Element {
  const [focusedSlot, setFocusedSlot] = useState<number | null>(null);

  useEffect(() => {
    if (typeof props.resetSignal === "number") {
      setFocusedSlot(null);
    }
  }, [props.resetSignal]);

  const metricsByKey = useMemo(() => {
    const defs = buildTelemetryMetricDefs(props.config, props.metricMode ?? "CALIBRATED");
    return new Map(defs.map((def) => [def.key, def]));
  }, [props.config, props.metricMode]);

  const metricValuesByKey = useMemo(() => {
    const series = new Map<string, Array<number | undefined>>();
    for (const metricKey of DEFAULT_TELEMETRY_METRICS) {
      series.set(metricKey, []);
    }
    for (const point of props.history) {
      for (const metricKey of DEFAULT_TELEMETRY_METRICS) {
        const metric = metricsByKey.get(metricKey);
        const bucket = series.get(metricKey);
        if (!bucket || !metric) continue;
        bucket.push(metric.valueAt(point));
      }
    }
    return series;
  }, [metricsByKey, props.history]);

  return (
    <div className="telemetry-plot-grid">
      {DEFAULT_TELEMETRY_LAYOUT.map((metricKey, index) => {
        if (!metricKey) {
          return <div key={`metric_spacer_${index}`} className="telemetry-plot-spacer" aria-hidden="true" />;
        }
        const metric = metricsByKey.get(metricKey);
        if (!metric) return null;
        const rawValues = metricValuesByKey.get(metric.key) ?? [];
        const values = downsampleForRender(rawValues, props.maxRenderPoints ?? MAX_RENDER_POINTS);
        const range = computeRange(values);
        const path = range ? linePath(values, range.min, range.max, CHART_WIDTH, CHART_HEIGHT) : "";

        const latestPoint = props.telemetry ?? props.history[props.history.length - 1] ?? null;
        const latestValue = latestPoint ? metric.valueAt(latestPoint) : undefined;
        const resolvedLatest =
          typeof latestValue === "number" && Number.isFinite(latestValue) ? latestValue : findLatestFinite(values);
        const valueLabel =
          typeof resolvedLatest === "number" && Number.isFinite(resolvedLatest)
            ? `${resolvedLatest.toFixed(metric.decimals)} ${metric.unit}`
            : "--";
        const secondaryText = latestPoint ? metric.secondaryTextAt?.(latestPoint) ?? null : null;

        const focusEnabled = focusedSlot !== null;
        const isFocused = focusedSlot === index;
        const cardClass = `telemetry-plot-card ${isFocused ? "focused" : ""} ${focusEnabled && !isFocused ? "compact" : ""}`;

        return (
          <button
            type="button"
            key={`metric_${index}_${metric.key}`}
            className={cardClass}
            onClick={() => setFocusedSlot((prev) => (prev === index ? null : index))}
            title="Click to enlarge or reset"
          >
            <div className="telemetry-plot-head">
              <div className="telemetry-plot-head-copy">
                <p>{metric.label}</p>
                {secondaryText ? <span className="telemetry-plot-subvalue">{secondaryText}</span> : null}
              </div>
              <strong>{valueLabel}</strong>
            </div>

            {range ? (
              <svg viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={metric.label}>
                {Array.from({ length: 5 }).map((_, lineIdx) => {
                  const y = (lineIdx / 4) * CHART_HEIGHT;
                  return <line key={`grid_${lineIdx}`} x1={0} y1={y} x2={CHART_WIDTH} y2={y} className="plot-grid-line" />;
                })}
                <path d={path} className="telemetry-line" style={{ stroke: metric.color }} />
              </svg>
            ) : (
              <p className="muted">Waiting for data...</p>
            )}
          </button>
        );
      })}
    </div>
  );
}
