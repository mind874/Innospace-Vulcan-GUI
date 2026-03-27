import { useEffect, useMemo, useState } from "react";
import {
  applyLoadCellCalibration,
  PRESSURE_CALIBRATION_CHANNEL_IDS,
  THERMOCOUPLE_FIELDS,
  calibratedFieldFromCalibrationChannel,
  voltageFieldFromCalibrationChannel
} from "@shared/logic";
import type {
  ExportRecordingResult,
  PortConnectionState,
  RecordingState,
  StandConfig,
  StandMode,
  TelemetryPoint,
  ThermocoupleField
} from "@shared/types";
import { TelemetryPlotGrid } from "./TelemetryPlotGrid";

interface TelemetryPanelProps {
  telemetry: TelemetryPoint | null;
  history: TelemetryPoint[];
  ports: PortConnectionState;
  sessionDir: string;
  mode: StandMode;
  recording: RecordingState;
  config: StandConfig;
  busy: boolean;
  onStartRecording: () => Promise<void>;
  onStopRecording: () => Promise<void>;
  onExportRecording: (recordingId?: string) => Promise<ExportRecordingResult>;
}

const MOCK_SAMPLE_MS = 120;
const MOCK_MAX_POINTS = 12_000;

function clampNonNegative(value: number): number {
  return Math.max(0, value);
}

function withMockCalibration(point: TelemetryPoint, config: StandConfig): TelemetryPoint {
  const next: TelemetryPoint = { ...point };

  for (const channel of PRESSURE_CALIBRATION_CHANNEL_IDS) {
    const rawField = voltageFieldFromCalibrationChannel(channel);
    const calField = calibratedFieldFromCalibrationChannel(channel);
    const rawValue = next[rawField];
    const calibration = config.pressureCalibration.channels[channel];
    if (typeof rawValue !== "number" || !Number.isFinite(rawValue) || !calibration.enabled) {
      delete next[calField];
      continue;
    }

    const dv = calibration.voltageHigh - calibration.voltageLow;
    if (!Number.isFinite(dv) || Math.abs(dv) < 1e-9) {
      delete next[calField];
      continue;
    }

    const ratio = (rawValue - calibration.voltageLow) / dv;
    next[calField] = calibration.valueLow + ratio * (calibration.valueHigh - calibration.valueLow);
  }

  next.forceRaw = next.forceN;
  const correctedForce = applyLoadCellCalibration(next.forceRaw, config.loadCellCalibration);
  if (typeof correctedForce === "number" && Number.isFinite(correctedForce)) {
    next.forceN = correctedForce;
  }

  for (const field of THERMOCOUPLE_FIELDS) {
    const channel = field as ThermocoupleField;
    const raw = next[channel];
    const cal = config.thermocoupleCalibration.channels[channel];
    if (typeof raw !== "number" || !Number.isFinite(raw) || !cal.enabled) continue;
    const corrected = raw * cal.gain + cal.offset;
    if (Number.isFinite(corrected)) {
      next[channel] = corrected;
    }
  }
  if (typeof next.tc1C === "number" && Number.isFinite(next.tc1C)) {
    next.tempC = next.tc1C;
  }

  return next;
}

function buildMockPoint(timestampMs: number, tSec: number, config: StandConfig): TelemetryPoint {
  const cycleSec = tSec % 85;
  const noiseSlow = Math.sin(tSec * 0.31) * 0.08;
  const noiseFast = Math.sin(tSec * 2.7) * 0.05 + Math.cos(tSec * 4.1) * 0.03;

  let pressureBar = 0.3;
  let p2Bar = 0.2;
  let p3Bar = 0.1;
  let tempC = 24;
  let forceN = 0;

  if (cycleSec < 12) {
    pressureBar = 0.35 + noiseSlow;
    p2Bar = 0.22 + noiseSlow * 0.8;
    p3Bar = 0.12 + noiseFast * 0.3;
    tempC = 24.5 + noiseSlow * 0.6;
    forceN = 4 + Math.abs(noiseFast) * 6;
  } else if (cycleSec < 28) {
    const f = (cycleSec - 12) / 16;
    pressureBar = 0.4 + f * 8.8 + noiseFast * 0.25;
    p2Bar = 0.25 + f * 7.2 + noiseFast * 0.2;
    p3Bar = 0.15 + f * 3.7 + noiseSlow * 0.25;
    tempC = 25 + f * 8 + noiseSlow * 0.8;
    forceN = 8 + f * 40 + Math.abs(noiseFast) * 10;
  } else if (cycleSec < 40) {
    pressureBar = 9.1 + noiseFast * 0.22;
    p2Bar = 7.4 + noiseFast * 0.18;
    p3Bar = 3.9 + noiseSlow * 0.2;
    tempC = 33 + noiseSlow * 0.9;
    forceN = 20 + Math.abs(noiseFast) * 18;
  } else if (cycleSec < 48) {
    const f = (cycleSec - 40) / 8;
    pressureBar = 9.1 - f * 2.4 + Math.sin(tSec * 5.6) * 0.28;
    p2Bar = 7.4 - f * 1.9 + Math.sin(tSec * 5.1 + 0.6) * 0.22;
    p3Bar = 3.9 + f * 1.4 + Math.sin(tSec * 3.2) * 0.16;
    tempC = 35 + f * 130 + Math.sin(tSec * 2.1) * 2.3;
    forceN = 50 + f * 690 + Math.sin(tSec * 4.5) * 32;
  } else if (cycleSec < 58) {
    pressureBar = 6.8 + Math.sin(tSec * 2.3) * 0.34 + noiseFast * 0.2;
    p2Bar = 5.7 + Math.sin(tSec * 2.0 + 0.8) * 0.26 + noiseFast * 0.2;
    p3Bar = 5.2 + Math.sin(tSec * 2.6 + 0.4) * 0.22;
    tempC = 165 + (cycleSec - 48) * 2.1 + Math.sin(tSec * 1.4) * 2.7;
    forceN = 720 + Math.sin(tSec * 3.3) * 45 + noiseFast * 25;
  } else if (cycleSec < 67) {
    const f = (cycleSec - 58) / 9;
    pressureBar = 6.7 - f * 5.8 + noiseFast * 0.18;
    p2Bar = 5.6 - f * 4.9 + noiseFast * 0.16;
    p3Bar = 5.1 - f * 4.1 + noiseSlow * 0.18;
    tempC = 186 - f * 42 + Math.sin(tSec * 1.2) * 1.8;
    forceN = 690 - f * 650 + Math.sin(tSec * 2.2) * 20;
  } else {
    const f = (cycleSec - 67) / 18;
    pressureBar = 0.9 - f * 0.6 + noiseSlow * 0.2;
    p2Bar = 0.6 - f * 0.4 + noiseSlow * 0.15;
    p3Bar = 0.45 - f * 0.25 + noiseFast * 0.1;
    tempC = 144 - f * 58 + Math.sin(tSec * 0.75) * 1.4;
    forceN = 30 - f * 24 + Math.abs(noiseFast) * 6;
  }

  pressureBar = clampNonNegative(pressureBar);
  p2Bar = clampNonNegative(p2Bar);
  p3Bar = clampNonNegative(p3Bar);
  tempC = clampNonNegative(tempC);
  forceN = clampNonNegative(forceN);

  const dp1Bar = clampNonNegative(pressureBar - p2Bar + Math.sin(tSec * 2.5) * 0.08);
  const currentMa = Math.min(20, Math.max(4, 4 + pressureBar * (16 / 25)));

  const pressureToVolt = (bar: number, fullScaleBar = 25) =>
    Math.max(0.48, Math.min(2.4, 0.48 + (bar / fullScaleBar) * 1.92));
  const p1V = pressureToVolt(pressureBar);
  const p2V = pressureToVolt(p2Bar);
  const p3V = pressureToVolt(p3Bar);
  const p8Bar = clampNonNegative(58 + pressureBar * 7.2 + Math.sin(tSec * 0.9) * 4.5);
  const p9Bar = clampNonNegative(52 + p2Bar * 6.8 + Math.cos(tSec * 0.85) * 4.2);

  const point: TelemetryPoint = {
    timestampMs,
    forceN,
    pressureBar,
    p2Bar,
    p3Bar,
    dp1Bar,
    currentMa,
    tempC,
    p1V,
    p2V,
    p3V,
    p4V: pressureToVolt(Math.max(0, pressureBar * 0.9)),
    p5V: pressureToVolt(Math.max(0, pressureBar * 0.8)),
    p6V: pressureToVolt(Math.max(0, pressureBar * 0.7)),
    p7V: pressureToVolt(Math.max(0, pressureBar * 0.6)),
    p8V: pressureToVolt(p8Bar, 250),
    p9V: pressureToVolt(p9Bar, 250),
    tc1C: tempC,
    tc2C: tempC - 2.1,
    tc3C: tempC + 1.4,
    tc4C: tempC - 0.9
  };

  return withMockCalibration(point, config);
}

function portStatusLabel(phase: PortConnectionState["phase"]): string {
  switch (phase) {
    case "OPENING":
      return "OPENING";
    case "VALIDATING":
      return "VALIDATING";
    case "READY":
      return "READY";
    case "ERROR":
      return "ERROR";
    case "DISCONNECTED":
    default:
      return "DISCONNECTED";
  }
}

function portStatusTone(phase: PortConnectionState["phase"]): "ok" | "bad" | "muted" {
  if (phase === "READY") return "ok";
  if (phase === "ERROR") return "bad";
  return "muted";
}

export function TelemetryPanel(props: TelemetryPanelProps): JSX.Element {
  const [windowSec, setWindowSec] = useState(10);
  const [mockEnabled, setMockEnabled] = useState(false);
  const [mockHistory, setMockHistory] = useState<TelemetryPoint[]>([]);
  const [recordMessage, setRecordMessage] = useState("");
  const [recordActionBusy, setRecordActionBusy] = useState(false);
  const [gridResetSignal, setGridResetSignal] = useState(0);

  useEffect(() => {
    if (!mockEnabled) {
      setMockHistory([]);
      return;
    }

    const startedAtMs = Date.now();
    const sample = () => {
      const now = Date.now();
      const tSec = (now - startedAtMs) / 1000;
      const point = buildMockPoint(now, tSec, props.config);
      setMockHistory((prev) => {
        const next = [...prev, point];
        if (next.length <= MOCK_MAX_POINTS) return next;
        return next.slice(next.length - MOCK_MAX_POINTS);
      });
    };

    sample();
    const timer = window.setInterval(sample, MOCK_SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, [mockEnabled, props.config]);

  const sourceHistory = mockEnabled ? mockHistory : props.history;
  const sourceTelemetry = mockEnabled ? (mockHistory[mockHistory.length - 1] ?? null) : props.telemetry;
  const sourceHistoryVersion =
    sourceHistory.length > 0
      ? `${sourceHistory.length}:${sourceHistory[sourceHistory.length - 1]?.timestampMs ?? 0}`
      : "0";

  const filteredHistory = useMemo(() => {
    if (sourceHistory.length === 0) return [];
    if (windowSec <= 0) return sourceHistory;
    const newestTs = sourceHistory[sourceHistory.length - 1]?.timestampMs ?? 0;
    const cutoff = newestTs - windowSec * 1000;
    return sourceHistory.filter((point) => point.timestampMs >= cutoff);
  }, [sourceHistory, sourceHistoryVersion, windowSec]);

  const canExport = props.mode === "SAFE" && !props.recording.active && Boolean(props.recording.recordingId);

  const handleRecordToggle = async (): Promise<void> => {
    setRecordActionBusy(true);
    setRecordMessage("");
    try {
      if (props.recording.active) {
        await props.onStopRecording();
        setRecordMessage("Recording stopped");
      } else {
        await props.onStartRecording();
        setRecordMessage("Recording started");
      }
    } catch (err) {
      setRecordMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setRecordActionBusy(false);
    }
  };

  const handleExport = async (): Promise<void> => {
    setRecordActionBusy(true);
    setRecordMessage("");
    try {
      const result = await props.onExportRecording(props.recording.recordingId ?? undefined);
      if (result.ok) {
        setRecordMessage(`Exported: ${result.path}`);
      } else if (result.error && result.error !== "Cancelled") {
        setRecordMessage(result.error);
      }
    } catch (err) {
      setRecordMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setRecordActionBusy(false);
    }
  };

  return (
    <section className="panel telemetry-panel">
      <div className="section-title-row telemetry-head-row">
        <h2>Live Telemetry</h2>
        <div className="telemetry-head-controls">
          <label className="telemetry-window-control">
            Window
            <select value={String(windowSec)} onChange={(event) => setWindowSec(Number.parseInt(event.target.value, 10))}>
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

          <button
            type="button"
            className={`telemetry-layout-btn telemetry-mock-btn ${mockEnabled ? "active" : ""}`}
            onClick={() => setMockEnabled((prev) => !prev)}
          >
            {mockEnabled ? "Mock ON" : "Mock OFF"}
          </button>

          <button
            type="button"
            className={`telemetry-layout-btn ${props.recording.active ? "recording-active" : ""}`}
            disabled={props.busy || recordActionBusy}
            onClick={() => void handleRecordToggle()}
          >
            {props.recording.active ? "Stop Recording" : "Record Data"}
          </button>

          <button
            type="button"
            className="telemetry-layout-btn"
            disabled={props.busy || recordActionBusy || !canExport}
            onClick={() => void handleExport()}
            title={canExport ? "Export current recording" : "Export is available only in SAFE mode after recording stops"}
          >
            Export Data
          </button>

          <span className={`${portStatusTone(props.ports.phase)} telemetry-link-state`}>
            ECU {portStatusLabel(props.ports.phase)}
          </span>
        </div>
      </div>

      <TelemetryPlotGrid
        config={props.config}
        telemetry={sourceTelemetry}
        history={filteredHistory}
        resetSignal={gridResetSignal}
      />

      <div className="port-status">
        <p className="muted">
          {recordMessage ||
            (props.recording.active
              ? `Recording ${props.recording.recordingId ?? ""} (${props.recording.samples} samples, ${props.recording.events} events)`
              : `Session: ${props.sessionDir || "pending"} | Port: ${props.ports.portPath || "unassigned"} | Link: ${portStatusLabel(props.ports.phase)}${props.ports.lastError ? ` | Error: ${props.ports.lastError}` : ""}`)}
        </p>
      </div>
    </section>
  );
}
