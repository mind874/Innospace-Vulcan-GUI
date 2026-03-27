import { useEffect, useMemo, useRef, useState } from "react";
import { PRESSURE_SENSOR_NAME_BY_CHANNEL, THERMOCOUPLE_NAME_BY_FIELD } from "@shared/channelNames";
import {
  PRESSURE_CALIBRATION_CHANNEL_IDS,
  THERMOCOUPLE_FIELDS,
  averageTelemetryWindowEndingAt,
  applyLoadCellCalibration,
  applyTwoPointCalibration,
  zeroPressureCalibrationAtVoltage,
  zeroLoadCellCalibrationAtRaw,
  voltageFieldFromCalibrationChannel
} from "@shared/logic";
import type {
  LoadCellCalibrationPoint,
  PortConnectionState,
  PressureCalibrationChannelId,
  SerialPortInfo,
  StandConfig,
  TelemetryPoint,
  ThermocoupleField
} from "@shared/types";

interface ConfigPanelProps {
  config: StandConfig;
  ports: SerialPortInfo[];
  busy: boolean;
  portState: PortConnectionState;
  telemetry: TelemetryPoint | null;
  telemetryHistory: TelemetryPoint[];
  onRefreshPorts: () => Promise<void>;
  onConnectPorts: () => Promise<void>;
  onDisconnectPorts: () => Promise<void>;
  onSaveConfig: (config: StandConfig) => Promise<void>;
}

const LOAD_CELL_CAPTURE_WINDOWS = [250, 500, 1000, 2000, 5000] as const;

function portStatusLabel(portState: PortConnectionState): string {
  switch (portState.phase) {
    case "OPENING":
      return "ECU OPENING";
    case "VALIDATING":
      return "ECU VALIDATING";
    case "READY":
      return "ECU READY";
    case "ERROR":
      return "ECU ERROR";
    case "DISCONNECTED":
    default:
      return "ECU DISCONNECTED";
  }
}

function portStatusTone(portState: PortConnectionState): "ok" | "bad" | "muted" {
  if (portState.phase === "READY") return "ok";
  if (portState.phase === "ERROR") return "bad";
  return "muted";
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fmt(value: number | null | undefined, decimals: number): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(decimals) : "--";
}

function createLoadCellPoint(raw: number, value = 0): LoadCellCalibrationPoint {
  const token = Math.random().toString(36).slice(2, 8);
  return {
    id: `lc_${Date.now()}_${token}`,
    raw,
    value
  };
}

export function ConfigPanel(props: ConfigPanelProps): JSX.Element {
  const [draft, setDraft] = useState<StandConfig>(deepClone(props.config));
  const [dirty, setDirty] = useState(false);
  const [loadCellCaptureWindowMs, setLoadCellCaptureWindowMs] = useState<number>(1000);
  const lastConfigHashRef = useRef<string>(JSON.stringify(props.config));

  useEffect(() => {
    if (dirty) return;
    const incomingHash = JSON.stringify(props.config);
    if (incomingHash === lastConfigHashRef.current) return;
    lastConfigHashRef.current = incomingHash;
    setDraft(deepClone(props.config));
  }, [props.config, dirty]);

  const setSerial = (key: keyof StandConfig["serial"], value: string | number) => {
    setDraft((prev) => ({
      ...prev,
      serial: {
        ...prev.serial,
        [key]: value
      }
    }));
    setDirty(true);
  };

  const setPolicy = (key: keyof StandConfig["policy"], value: boolean) => {
    setDraft((prev) => ({
      ...prev,
      policy: {
        ...prev.policy,
        [key]: value
      }
    }));
    setDirty(true);
  };

  const setOutput = (index: number, patch: Partial<StandConfig["outputs"][number]>) => {
    setDraft((prev) => ({
      ...prev,
      outputs: prev.outputs.map((output, idx) => (idx === index ? { ...output, ...patch } : output))
    }));
    setDirty(true);
  };

  const setPressureFaultThreshold = (value: number) => {
    setDraft((prev) => ({
      ...prev,
      pressureCalibration: {
        ...prev.pressureCalibration,
        faultLowVoltage: Math.max(0, Math.min(1, value))
      }
    }));
    setDirty(true);
  };

  const setPressureCalibrationChannel = (
    channel: PressureCalibrationChannelId,
    patch: Partial<StandConfig["pressureCalibration"]["channels"][PressureCalibrationChannelId]>
  ) => {
    setDraft((prev) => ({
      ...prev,
      pressureCalibration: {
        ...prev.pressureCalibration,
        channels: {
          ...prev.pressureCalibration.channels,
          [channel]: {
            ...prev.pressureCalibration.channels[channel],
            ...patch
          }
        }
      }
    }));
    setDirty(true);
  };

  const setLoadCellCalibration = (patch: Partial<StandConfig["loadCellCalibration"]>) => {
    setDraft((prev) => ({
      ...prev,
      loadCellCalibration: {
        ...prev.loadCellCalibration,
        ...patch
      }
    }));
    setDirty(true);
  };

  const setLoadCellPoint = (pointId: string, patch: Partial<LoadCellCalibrationPoint>) => {
    setDraft((prev) => ({
      ...prev,
      loadCellCalibration: {
        ...prev.loadCellCalibration,
        points: prev.loadCellCalibration.points.map((point) =>
          point.id === pointId ? { ...point, ...patch } : point
        )
      }
    }));
    setDirty(true);
  };

  const addLoadCellPoint = (raw: number, value = 0) => {
    setDraft((prev) => ({
      ...prev,
      loadCellCalibration: {
        ...prev.loadCellCalibration,
        points: [...prev.loadCellCalibration.points, createLoadCellPoint(raw, value)].slice(0, 32)
      }
    }));
    setDirty(true);
  };

  const removeLoadCellPoint = (pointId: string) => {
    setDraft((prev) => ({
      ...prev,
      loadCellCalibration: {
        ...prev.loadCellCalibration,
        points: prev.loadCellCalibration.points.filter((point) => point.id !== pointId)
      }
    }));
    setDirty(true);
  };

  const sortLoadCellPoints = () => {
    setDraft((prev) => ({
      ...prev,
      loadCellCalibration: {
        ...prev.loadCellCalibration,
        points: [...prev.loadCellCalibration.points].sort((a, b) => a.raw - b.raw)
      }
    }));
    setDirty(true);
  };

  const setThermocoupleCalibrationChannel = (
    field: ThermocoupleField,
    patch: Partial<StandConfig["thermocoupleCalibration"]["channels"][ThermocoupleField]>
  ) => {
    setDraft((prev) => ({
      ...prev,
      thermocoupleCalibration: {
        ...prev.thermocoupleCalibration,
        channels: {
          ...prev.thermocoupleCalibration.channels,
          [field]: {
            ...prev.thermocoupleCalibration.channels[field],
            ...patch
          }
        }
      }
    }));
    setDirty(true);
  };

  const pressureLiveVoltage = (channelId: PressureCalibrationChannelId): number | null => {
    const field = voltageFieldFromCalibrationChannel(channelId);
    return finiteOrNull(props.telemetry?.[field]);
  };

  const liveForceRaw = finiteOrNull(props.telemetry?.forceRaw) ?? finiteOrNull(props.telemetry?.forceN);
  const liveForceCal =
    liveForceRaw === null ? null : applyLoadCellCalibration(liveForceRaw, draft.loadCellCalibration) ?? liveForceRaw;
  const liveTelemetryTimestampMs =
    finiteOrNull(props.telemetry?.timestampMs) ??
    finiteOrNull(props.telemetryHistory[props.telemetryHistory.length - 1]?.timestampMs);
  const liveForceAvgRaw = useMemo(() => {
    if (liveTelemetryTimestampMs === null) return null;
    return averageTelemetryWindowEndingAt(
      props.telemetryHistory,
      liveTelemetryTimestampMs,
      loadCellCaptureWindowMs,
      (point) => finiteOrNull(point.forceRaw) ?? finiteOrNull(point.forceN)
    );
  }, [liveTelemetryTimestampMs, loadCellCaptureWindowMs, props.telemetryHistory]);
  const liveForceAvgCal =
    liveForceAvgRaw === null
      ? null
      : applyLoadCellCalibration(liveForceAvgRaw, draft.loadCellCalibration) ?? liveForceAvgRaw;

  const zeroLoadCellAtLive = () => {
    if (liveForceAvgRaw === null) return;
    setLoadCellCalibration(zeroLoadCellCalibrationAtRaw(draft.loadCellCalibration, liveForceAvgRaw));
  };

  const persistDraft = async (next: StandConfig) => {
    setDraft(next);
    await props.onSaveConfig(next);
    setDirty(false);
    lastConfigHashRef.current = JSON.stringify(next);
  };

  const zeroPressureAtLive = async (channelId: PressureCalibrationChannelId) => {
    const liveVoltage = pressureLiveVoltage(channelId);
    if (liveVoltage === null) return;
    const next: StandConfig = {
      ...draft,
      pressureCalibration: {
        ...draft.pressureCalibration,
        channels: {
          ...draft.pressureCalibration.channels,
          [channelId]: zeroPressureCalibrationAtVoltage(
            draft.pressureCalibration.channels[channelId],
            liveVoltage
          )
        }
      }
    };
    await persistDraft(next);
  };

  const handleSaveConfig = async () => {
    await persistDraft(draft);
  };

  const connectDisabled =
    props.busy || props.portState.phase === "OPENING" || props.portState.phase === "VALIDATING";
  const disconnectDisabled = props.busy || !props.portState.transportOpen;

  return (
    <section className="panel config-panel">
      <div className="section-title-row">
        <h2>Configuration</h2>
        <p>Relay mapping and direct USB serial settings are editable here.</p>
      </div>

      <div className="config-actions">
        <button disabled={props.busy} onClick={() => void props.onRefreshPorts()}>
          Refresh Ports
        </button>
        <button disabled={connectDisabled} onClick={() => void props.onConnectPorts()}>
          Connect Ports
        </button>
        <button disabled={disconnectDisabled} onClick={() => void props.onDisconnectPorts()}>
          Disconnect Ports
        </button>
        <button disabled={props.busy || !dirty} onClick={() => void handleSaveConfig()}>
          Save Config
        </button>
      </div>

      <div className="serial-grid">
        <label>
          Direct USB ECU Port
          <select
            value={draft.serial.portPath}
            onChange={(event) => setSerial("portPath", event.target.value)}
            disabled={props.busy}
          >
            <option value="">-- Select serial port --</option>
            {props.ports.map((port) => (
              <option key={`port_${port.path}`} value={port.path}>
                {port.path}
              </option>
            ))}
          </select>
        </label>

        <label>
          Baud
          <input
            type="number"
            min={9600}
            step={100}
            value={draft.serial.baud}
            onChange={(event) => setSerial("baud", Number.parseInt(event.target.value, 10) || 460800)}
            disabled={props.busy}
          />
        </label>
      </div>

      <div className="policy-row">
        <span className="policy-note">
          Critical outputs (MOV, MFV, igniters) are ARM/AUTOSEQ only unless manual override is enabled.
        </span>

        <label>
          <input
            type="checkbox"
            checked={draft.policy.manualAllowsCritical}
            onChange={(event) => setPolicy("manualAllowsCritical", event.target.checked)}
            disabled={props.busy}
          />
          Allow critical outputs in MANUAL mode
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.policy.abortRequiresClear}
            onChange={(event) => setPolicy("abortRequiresClear", event.target.checked)}
            disabled={props.busy}
          />
          Abort latches until explicit clear
        </label>
      </div>

      <div className="config-status-row">
        <span className={portStatusTone(props.portState)}>{portStatusLabel(props.portState)}</span>
        <span className={dirty ? "bad" : "ok"}>{dirty ? "CONFIG UNSAVED" : "CONFIG SAVED"}</span>
        <span className="muted">
          {props.portState.lastError
            ? `Link error: ${props.portState.lastError}`
            : `Calibration changes persist when you click Save Config.${props.portState.portPath ? ` Port: ${props.portState.portPath}` : ""}`}
        </span>
      </div>

      <div className="mapping-table-wrap">
        <table className="mapping-table">
          <thead>
            <tr>
              <th>Output</th>
              <th>Type</th>
              <th>Ch</th>
              <th>Critical</th>
            </tr>
          </thead>
          <tbody>
            {draft.outputs.map((output, index) => (
              <tr key={output.id}>
                <td>{output.name}</td>
                <td>
                  {output.kind === "VALVE" ? (
                    <select
                      value={output.valveType ?? "NC"}
                      onChange={(event) =>
                        setOutput(index, {
                          valveType: event.target.value as "NO" | "NC"
                        })
                      }
                      disabled={props.busy}
                    >
                      <option value="NC">NC</option>
                      <option value="NO">NO</option>
                    </select>
                  ) : (
                    output.kind
                  )}
                </td>
                <td>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={output.address.channel}
                    onChange={(event) => {
                      const nextChannel = Math.max(1, Math.min(8, Number.parseInt(event.target.value, 10) || 1));
                      setOutput(index, {
                        address: {
                          ...output.address,
                          channel: nextChannel
                        }
                      });
                    }}
                    disabled={props.busy}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={output.critical}
                    onChange={(event) => setOutput(index, { critical: event.target.checked })}
                    disabled={props.busy}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="calibration-wrap">
        <div className="section-title-row">
          <h2>Pressure Calibration</h2>
          <p>Two-point linear conversion from raw volts. Defaults assume 0.48 V zero and 2.4 V full-scale.</p>
        </div>

        <div className="calibration-threshold-row">
          <label>
            Low Voltage Fault Threshold (V)
            <input
              type="number"
              min={0}
              max={1}
              step={0.001}
              value={draft.pressureCalibration.faultLowVoltage}
              onChange={(event) =>
                setPressureFaultThreshold(Number.parseFloat(event.target.value) || 0)
              }
              disabled={props.busy}
            />
          </label>
          <p className="muted">Raw voltages at or below threshold are treated as channel faults.</p>
        </div>

        <div className="mapping-table-wrap calibration-table-wrap">
          <table className="mapping-table calibration-table">
            <thead>
              <tr>
                <th>Sensor</th>
                <th>Enabled</th>
                <th>Live V</th>
                <th>Live Eng</th>
                <th>V Low</th>
                <th>Eng Low</th>
                <th>V High</th>
                <th>Eng High</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody>
              {PRESSURE_CALIBRATION_CHANNEL_IDS.map((channelId) => {
                const calibration = draft.pressureCalibration.channels[channelId];
                const channelCode = channelId.replace("_v", "").toUpperCase();
                const liveVoltage = pressureLiveVoltage(channelId);
                const liveCal = liveVoltage === null ? null : applyTwoPointCalibration(liveVoltage, calibration);
                return (
                  <tr key={channelId}>
                    <td>
                      {channelCode} · {PRESSURE_SENSOR_NAME_BY_CHANNEL[channelId]}
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        checked={calibration.enabled}
                        onChange={(event) =>
                          setPressureCalibrationChannel(channelId, { enabled: event.target.checked })
                        }
                        disabled={props.busy}
                      />
                    </td>
                    <td>
                      <span className="mono">{fmt(liveVoltage, 4)}</span>
                    </td>
                    <td>
                      <div className="calibration-live-cell">
                        <span className="mono">{fmt(liveCal, 3)}</span>
                        <button
                          type="button"
                          className="calibration-capture-btn"
                          disabled={props.busy || liveVoltage === null}
                          onClick={() => void zeroPressureAtLive(channelId)}
                        >
                          Zero @ Live
                        </button>
                      </div>
                    </td>
                    <td className="calibration-field-cell">
                      <input
                        type="number"
                        step={0.001}
                        value={calibration.voltageLow}
                        onChange={(event) =>
                          setPressureCalibrationChannel(channelId, {
                            voltageLow: Number.parseFloat(event.target.value) || 0
                          })
                        }
                        disabled={props.busy}
                      />
                      <button
                        type="button"
                        className="calibration-capture-btn"
                        disabled={props.busy || liveVoltage === null}
                        onClick={() => {
                          if (liveVoltage === null) return;
                          setPressureCalibrationChannel(channelId, { voltageLow: liveVoltage });
                        }}
                      >
                        Live
                      </button>
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.001}
                        value={calibration.valueLow}
                        onChange={(event) =>
                          setPressureCalibrationChannel(channelId, {
                            valueLow: Number.parseFloat(event.target.value) || 0
                          })
                        }
                        disabled={props.busy}
                      />
                    </td>
                    <td className="calibration-field-cell">
                      <input
                        type="number"
                        step={0.001}
                        value={calibration.voltageHigh}
                        onChange={(event) =>
                          setPressureCalibrationChannel(channelId, {
                            voltageHigh: Number.parseFloat(event.target.value) || 0
                          })
                        }
                        disabled={props.busy}
                      />
                      <button
                        type="button"
                        className="calibration-capture-btn"
                        disabled={props.busy || liveVoltage === null}
                        onClick={() => {
                          if (liveVoltage === null) return;
                          setPressureCalibrationChannel(channelId, { voltageHigh: liveVoltage });
                        }}
                      >
                        Live
                      </button>
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.001}
                        value={calibration.valueHigh}
                        onChange={(event) =>
                          setPressureCalibrationChannel(channelId, {
                            valueHigh: Number.parseFloat(event.target.value) || 0
                          })
                        }
                        disabled={props.busy}
                      />
                    </td>
                    <td>
                      <input
                        value={calibration.unit}
                        onChange={(event) =>
                          setPressureCalibrationChannel(channelId, { unit: event.target.value })
                        }
                        disabled={props.busy}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="calibration-wrap">
        <div className="section-title-row">
          <h2>Load Cell Calibration</h2>
          <p>Map raw load-cell counts into thrust in N with zero/reference or piecewise points.</p>
        </div>

        <div className="calibration-threshold-row">
          <label>
            Mode
            <select
              value={draft.loadCellCalibration.mode}
              onChange={(event) =>
                setLoadCellCalibration({
                  mode: event.target.value === "PIECEWISE" ? "PIECEWISE" : "TWO_POINT"
                })
              }
              disabled={props.busy}
            >
              <option value="TWO_POINT">Two-point</option>
              <option value="PIECEWISE">Piecewise (multi-point)</option>
            </select>
          </label>
          <label className="inline-check">
            <input
              type="checkbox"
              checked={draft.loadCellCalibration.enabled}
              onChange={(event) => setLoadCellCalibration({ enabled: event.target.checked })}
              disabled={props.busy}
            />
            Enable load cell calibration
          </label>
          <label>
            Capture Window
            <select
              value={String(loadCellCaptureWindowMs)}
              onChange={(event) => setLoadCellCaptureWindowMs(Number.parseInt(event.target.value, 10) || 1000)}
              disabled={props.busy}
            >
              {LOAD_CELL_CAPTURE_WINDOWS.map((windowMs) => (
                <option key={windowMs} value={String(windowMs)}>
                  {windowMs} ms
                </option>
              ))}
            </select>
          </label>
          <p className="muted">
            Live raw counts: <span className="mono">{fmt(liveForceRaw, 3)}</span>{" "}
            | Live calibrated: <span className="mono">{fmt(liveForceCal, 3)}</span>{" "}
            | Avg raw counts: <span className="mono">{fmt(liveForceAvgRaw, 3)}</span>{" "}
            | Avg calibrated: <span className="mono">{fmt(liveForceAvgCal, 3)}</span>{" "}
            {draft.loadCellCalibration.unit}
          </p>
          <p className="muted">Use no-load counts for zero, then capture one or more known-force reference ranges.</p>
        </div>

        <div className="mapping-table-wrap calibration-table-wrap">
          <table className="mapping-table calibration-table">
            <thead>
              <tr>
                <th>Zero Counts</th>
                <th>Eng Low</th>
                <th>Reference Counts</th>
                <th>Eng High</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="calibration-field-cell">
                  <input
                    type="number"
                    step={0.001}
                    value={draft.loadCellCalibration.rawLow}
                    onChange={(event) =>
                      setLoadCellCalibration({ rawLow: Number.parseFloat(event.target.value) || 0 })
                    }
                    disabled={props.busy}
                  />
                  <button
                    type="button"
                    className="calibration-capture-btn"
                    disabled={props.busy || liveForceAvgRaw === null}
                    onClick={() => {
                      if (liveForceAvgRaw === null) return;
                      setLoadCellCalibration({ rawLow: liveForceAvgRaw });
                    }}
                  >
                    Avg
                  </button>
                </td>
                <td>
                  <input
                    type="number"
                    step={0.001}
                    value={draft.loadCellCalibration.valueLow}
                    onChange={(event) =>
                      setLoadCellCalibration({ valueLow: Number.parseFloat(event.target.value) || 0 })
                    }
                    disabled={props.busy}
                  />
                </td>
                <td className="calibration-field-cell">
                  <input
                    type="number"
                    step={0.001}
                    value={draft.loadCellCalibration.rawHigh}
                    onChange={(event) =>
                      setLoadCellCalibration({ rawHigh: Number.parseFloat(event.target.value) || 0 })
                    }
                    disabled={props.busy}
                  />
                  <button
                    type="button"
                    className="calibration-capture-btn"
                    disabled={props.busy || liveForceAvgRaw === null}
                    onClick={() => {
                      if (liveForceAvgRaw === null) return;
                      setLoadCellCalibration({ rawHigh: liveForceAvgRaw });
                    }}
                  >
                    Avg
                  </button>
                </td>
                <td>
                  <input
                    type="number"
                    step={0.001}
                    value={draft.loadCellCalibration.valueHigh}
                    onChange={(event) =>
                      setLoadCellCalibration({ valueHigh: Number.parseFloat(event.target.value) || 0 })
                    }
                    disabled={props.busy}
                  />
                </td>
                <td>
                  <input
                    value={draft.loadCellCalibration.unit}
                    onChange={(event) => setLoadCellCalibration({ unit: event.target.value })}
                    disabled={props.busy}
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="mapping-table-wrap calibration-table-wrap loadcell-piecewise-table">
          <table className="mapping-table calibration-table">
            <thead>
              <tr>
                <th>Point</th>
                <th>Raw Counts</th>
                <th>Eng</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {draft.loadCellCalibration.points.map((point, index) => (
                <tr key={point.id}>
                  <td>Pt {index + 1}</td>
                  <td className="calibration-field-cell">
                    <input
                      type="number"
                      step={0.001}
                      value={point.raw}
                      onChange={(event) =>
                        setLoadCellPoint(point.id, { raw: Number.parseFloat(event.target.value) || 0 })
                      }
                      disabled={props.busy}
                    />
                    <button
                      type="button"
                      className="calibration-capture-btn"
                      disabled={props.busy || liveForceAvgRaw === null}
                      onClick={() => {
                        if (liveForceAvgRaw === null) return;
                        setLoadCellPoint(point.id, { raw: liveForceAvgRaw });
                      }}
                    >
                      Avg
                    </button>
                  </td>
                  <td>
                    <input
                      type="number"
                      step={0.001}
                      value={point.value}
                      onChange={(event) =>
                        setLoadCellPoint(point.id, { value: Number.parseFloat(event.target.value) || 0 })
                      }
                      disabled={props.busy}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="calibration-capture-btn"
                      disabled={props.busy}
                      onClick={() => removeLoadCellPoint(point.id)}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
              {draft.loadCellCalibration.points.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    No piecewise points yet. Add at least 2 points for piecewise interpolation.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="calibration-inline-actions">
          <button
            type="button"
            disabled={props.busy || liveForceAvgRaw === null}
            onClick={zeroLoadCellAtLive}
          >
            Zero @ Avg
          </button>
          <button
            type="button"
            disabled={props.busy || liveForceAvgRaw === null}
            onClick={() => {
              if (liveForceAvgRaw === null) return;
              addLoadCellPoint(liveForceAvgRaw, 0);
            }}
          >
            Add Point @ Avg
          </button>
          <button
            type="button"
            disabled={props.busy || liveForceAvgRaw === null}
            onClick={() => {
              if (liveForceAvgRaw === null) return;
              setLoadCellCalibration({ rawHigh: liveForceAvgRaw });
            }}
          >
            Capture High @ Avg
          </button>
          <button
            type="button"
            disabled={props.busy || draft.loadCellCalibration.points.length < 2}
            onClick={() => sortLoadCellPoints()}
          >
            Sort Points by Raw
          </button>
          <button
            type="button"
            disabled={props.busy || !dirty}
            onClick={() => void handleSaveConfig()}
          >
            Save Config
          </button>
        </div>
      </div>

      <div className="calibration-wrap">
        <div className="section-title-row">
          <h2>Thermocouple Calibration</h2>
          <p>Per-channel gain and offset correction</p>
        </div>

        <div className="mapping-table-wrap calibration-table-wrap">
          <table className="mapping-table calibration-table">
            <thead>
              <tr>
                <th>Channel</th>
                <th>Enabled</th>
                <th>Live Raw (C)</th>
                <th>Gain</th>
                <th>Offset (C)</th>
                <th>Live Cal (C)</th>
                <th>Quick Action</th>
              </tr>
            </thead>
            <tbody>
              {THERMOCOUPLE_FIELDS.map((fieldKey) => {
                const field = fieldKey as ThermocoupleField;
                const calibration = draft.thermocoupleCalibration.channels[field];
                const liveRaw = finiteOrNull(props.telemetry?.[field]);
                const liveCal =
                  liveRaw === null
                    ? null
                    : calibration.enabled
                      ? liveRaw * calibration.gain + calibration.offset
                      : liveRaw;
                return (
                  <tr key={field}>
                    <td>{THERMOCOUPLE_NAME_BY_FIELD[field]}</td>
                    <td>
                      <input
                        type="checkbox"
                        checked={calibration.enabled}
                        onChange={(event) =>
                          setThermocoupleCalibrationChannel(field, { enabled: event.target.checked })
                        }
                        disabled={props.busy}
                      />
                    </td>
                    <td>
                      <span className="mono">{fmt(liveRaw, 2)}</span>
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.001}
                        value={calibration.gain}
                        onChange={(event) =>
                          setThermocoupleCalibrationChannel(field, {
                            gain: Number.parseFloat(event.target.value) || 0
                          })
                        }
                        disabled={props.busy}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.001}
                        value={calibration.offset}
                        onChange={(event) =>
                          setThermocoupleCalibrationChannel(field, {
                            offset: Number.parseFloat(event.target.value) || 0
                          })
                        }
                        disabled={props.busy}
                      />
                    </td>
                    <td>
                      <span className="mono">{fmt(liveCal, 2)}</span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="calibration-capture-btn"
                        disabled={props.busy || liveRaw === null}
                        onClick={() => {
                          if (liveRaw === null) return;
                          const nextOffset = -(liveRaw * calibration.gain);
                          setThermocoupleCalibrationChannel(field, { offset: nextOffset });
                        }}
                      >
                        Zero @ Live
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
