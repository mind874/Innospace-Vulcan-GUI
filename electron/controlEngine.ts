import { EventEmitter } from "node:events";
import path from "node:path";
import {
  compileAutosequenceWindows,
  findAutosequenceWindowConflicts
} from "@shared/autosequence";
import { defaultConfig } from "@shared/defaults";
import {
  applyLoadCellCalibration,
  applyTwoPointCalibration,
  calibratedFieldFromCalibrationChannel,
  computePhysicalOpen,
  createInitialRuntimeOutputs,
  desiredOpenToCoil,
  isCriticalActionAllowed,
  isValve,
  PRESSURE_CALIBRATION_CHANNEL_IDS,
  THERMOCOUPLE_FIELDS,
  voltageFieldFromCalibrationChannel
} from "@shared/logic";
import { standConfigSchema } from "@shared/schema";
import type {
  AutoseqAction,
  AutosequenceWindow,
  ExportRecordingResult,
  FaultEvent,
  ImportReplayResult,
  IpcGetSnapshotResponse,
  LogicalOutputConfig,
  ModeCommand,
  RecordedEvent,
  RecordingSummary,
  OutputRuntimeState,
  TelemetryPoint,
  LoadCellCalibrationConfig,
  PressureCalibrationChannel,
  PressureCalibrationConfig,
  PressureCalibrationChannelId,
  ThermocoupleCalibrationChannel,
  ThermocoupleCalibrationConfig,
  ThermocoupleField,
  ReplayData,
  SerialPortInfo,
  StandConfig,
  StandMode,
  StandSnapshot
} from "@shared/types";
import { ConfigStore } from "./configStore";
import { CsvLogger } from "./csvLogger";
import { EcuClient } from "./ecuClient";
import { LineSerialPort } from "./lineSerialPort";
import { RecorderService } from "./recorder";

const MAX_HISTORY_POINTS = 2_400;
const TELEMETRY_AVG_WINDOW = 5;
const TELEMETRY_AVG_MAX_WINDOW_MS = 250;
const TELEMETRY_SNAPSHOT_INTERVAL_MS = 100;
const MAX_FAULTS = 120;
const PRESSURE_FAULT_EPSILON = 0.000001;
const LOW_VOLTAGE_LOG_INTERVAL_MS = 180_000;
const DISPLAY_HISTORY_FIELDS: ReadonlyArray<keyof TelemetryPoint> = [
  "forceN",
  "pressureBar",
  "p2Bar",
  "p3Bar",
  "p4Bar",
  "p5Bar",
  "p6Bar",
  "p7Bar",
  "dp1Bar",
  "dp2Bar",
  "currentMa",
  "tempC",
  "p1V",
  "p2V",
  "p3V",
  "p4V",
  "p5V",
  "p6V",
  "p7V",
  "p8V",
  "p9V",
  "tc1C",
  "tc2C",
  "tc3C",
  "tc4C"
];

interface TelemetryFieldAccumulator {
  sum: number;
  count: number;
}

interface NormalizedConfigResult {
  config: StandConfig;
  warnings: string[];
}

interface ControlEngineEvents {
  snapshot: (snapshot: StandSnapshot) => void;
  fault: (fault: FaultEvent) => void;
}

function cloneConfig(config: StandConfig): StandConfig {
  return JSON.parse(JSON.stringify(config)) as StandConfig;
}

function modeIsValid(mode: string): mode is ModeCommand {
  return mode === "SAFE" || mode === "MANUAL" || mode === "ARM";
}

const OUTPUT_ORDER = ["press_2", "ch4_main", "press_1", "gox_main", "spark_power", "spare_8"] as const;
const LEGACY_OUTPUT_CHANNELS: Record<(typeof OUTPUT_ORDER)[number], number> = {
  press_1: 3,
  gox_main: 1,
  spark_power: 7,
  press_2: 4,
  ch4_main: 2,
  spare_8: 8
};

function clampRelayChannel(channel: number): number {
  return Math.max(1, Math.min(8, Math.trunc(channel || 1)));
}

function normalizeConfigLayout(config: StandConfig): NormalizedConfigResult {
  const warnings: string[] = [];
  const defaultOutputsById = new Map(defaultConfig.outputs.map((output) => [output.id, output]));
  const incomingById = new Map(config.outputs.map((output) => [output.id, output]));
  const legacyMapDetected = OUTPUT_ORDER.every((id) => {
    const incoming = incomingById.get(id);
    if (!incoming) return false;
    return clampRelayChannel(incoming.address.channel) === LEGACY_OUTPUT_CHANNELS[id];
  });
  const usedChannels = new Set<number>();

  const outputs: StandConfig["outputs"] = OUTPUT_ORDER.map((id) => {
    const fallback = defaultOutputsById.get(id);
    if (!fallback) {
      throw new Error(`Missing default output template for '${id}'`);
    }

    const incoming = incomingById.get(id);
    const requestedChannel = legacyMapDetected
      ? fallback.address.channel
      : Number(incoming?.address.channel ?? fallback.address.channel);
    let channel = clampRelayChannel(requestedChannel);

    if (
      !legacyMapDetected &&
      (!Number.isInteger(requestedChannel) || requestedChannel < 1 || requestedChannel > 8)
    ) {
      channel = fallback.address.channel;
      warnings.push(`${fallback.name} used invalid relay channel and was reset to CH${channel}`);
    }

    if (usedChannels.has(channel)) {
      let replacement = fallback.address.channel;
      if (usedChannels.has(replacement)) {
        for (let candidate = 1; candidate <= 8; candidate += 1) {
          if (!usedChannels.has(candidate)) {
            replacement = candidate;
            break;
          }
        }
      }
      warnings.push(`${fallback.name} used duplicate relay channel ${channel} and was reassigned to CH${replacement}`);
      channel = replacement;
    }
    usedChannels.add(channel);

    return {
      ...fallback,
      address: { channel }
    };
  });

  const validOutputIds = new Set(outputs.map((output) => output.id));
  const outputById = new Map(outputs.map((output) => [output.id, output]));

  const sanitizeActions = (actions: StandConfig["armPreset"], scope: string) => {
    return actions.filter((action) => {
      if (!validOutputIds.has(action.outputId)) {
        warnings.push(`${scope} removed unknown output '${action.outputId}'`);
        return false;
      }
      const output = outputById.get(action.outputId);
      if (action.kind === "SET_VALVE_POSITION" && output && !isValve(output)) {
        warnings.push(`${scope} removed valve-position action for non-valve output '${output.name}'`);
        return false;
      }
      return true;
    });
  };

  const armPreset = sanitizeActions(config.armPreset, "Arm preset");
  const safeArmPreset =
    armPreset.length > 0 ? armPreset : sanitizeActions(defaultConfig.armPreset, "Default arm preset");

  const autosequenceTemplate = config.autosequenceTemplate
    .filter((window) => {
      if (!validOutputIds.has(window.outputId)) {
        warnings.push(`Autosequence window '${window.name}' removed unknown output '${window.outputId}'`);
        return false;
      }
      return true;
    })
    .map((window) => ({
      ...window,
      startAtMs: Math.max(0, Math.trunc(window.startAtMs || 0)),
      durationMs: Math.max(1, Math.trunc(window.durationMs || 0))
    }));

  const baseCalibration: PressureCalibrationConfig = JSON.parse(
    JSON.stringify(defaultConfig.pressureCalibration)
  ) as PressureCalibrationConfig;
  const incomingCalibration = config.pressureCalibration ?? baseCalibration;
  const channels = { ...baseCalibration.channels };
  for (const channelId of PRESSURE_CALIBRATION_CHANNEL_IDS) {
    const incoming = incomingCalibration.channels?.[channelId];
    const fallback = baseCalibration.channels[channelId];
    const safeIncoming = incoming ?? fallback;
    const normalized: PressureCalibrationChannel = {
      enabled: safeIncoming.enabled ?? fallback.enabled,
      voltageLow: Number.isFinite(safeIncoming.voltageLow) ? safeIncoming.voltageLow : fallback.voltageLow,
      valueLow: Number.isFinite(safeIncoming.valueLow) ? safeIncoming.valueLow : fallback.valueLow,
      voltageHigh: Number.isFinite(safeIncoming.voltageHigh) ? safeIncoming.voltageHigh : fallback.voltageHigh,
      valueHigh: Number.isFinite(safeIncoming.valueHigh) ? safeIncoming.valueHigh : fallback.valueHigh,
      unit: (safeIncoming.unit || fallback.unit).trim() || fallback.unit
    };
    channels[channelId] = normalized;
  }

  const faultLowVoltage = Number.isFinite(incomingCalibration.faultLowVoltage)
    ? Math.max(0, Math.min(1, incomingCalibration.faultLowVoltage))
    : baseCalibration.faultLowVoltage;

  const baseLoadCellCalibration: LoadCellCalibrationConfig = JSON.parse(
    JSON.stringify(defaultConfig.loadCellCalibration)
  ) as LoadCellCalibrationConfig;
  const incomingLoadCellCalibration = config.loadCellCalibration ?? baseLoadCellCalibration;
  const normalizedLoadCellPoints = (incomingLoadCellCalibration.points ?? [])
    .map((point, index) => {
      const raw = Number(point?.raw);
      const value = Number(point?.value);
      if (!Number.isFinite(raw) || !Number.isFinite(value)) return null;
      const id = `${point?.id ?? `pt_${index}`}`.trim() || `pt_${index}`;
      return { id, raw, value };
    })
    .filter((point): point is { id: string; raw: number; value: number } => point !== null)
    .slice(0, 32);
  const loadCellCalibration: LoadCellCalibrationConfig = {
    enabled: incomingLoadCellCalibration.enabled ?? baseLoadCellCalibration.enabled,
    mode:
      incomingLoadCellCalibration.mode === "PIECEWISE" || incomingLoadCellCalibration.mode === "TWO_POINT"
        ? incomingLoadCellCalibration.mode
        : baseLoadCellCalibration.mode,
    rawLow: Number.isFinite(incomingLoadCellCalibration.rawLow)
      ? incomingLoadCellCalibration.rawLow
      : baseLoadCellCalibration.rawLow,
    valueLow: Number.isFinite(incomingLoadCellCalibration.valueLow)
      ? incomingLoadCellCalibration.valueLow
      : baseLoadCellCalibration.valueLow,
    rawHigh: Number.isFinite(incomingLoadCellCalibration.rawHigh)
      ? incomingLoadCellCalibration.rawHigh
      : baseLoadCellCalibration.rawHigh,
    valueHigh: Number.isFinite(incomingLoadCellCalibration.valueHigh)
      ? incomingLoadCellCalibration.valueHigh
      : baseLoadCellCalibration.valueHigh,
    points: normalizedLoadCellPoints,
    unit: (incomingLoadCellCalibration.unit || baseLoadCellCalibration.unit).trim() || baseLoadCellCalibration.unit
  };

  const baseThermocoupleCalibration: ThermocoupleCalibrationConfig = JSON.parse(
    JSON.stringify(defaultConfig.thermocoupleCalibration)
  ) as ThermocoupleCalibrationConfig;
  const incomingThermocoupleCalibration = config.thermocoupleCalibration ?? baseThermocoupleCalibration;
  const thermocoupleChannels = { ...baseThermocoupleCalibration.channels };
  for (const channelField of THERMOCOUPLE_FIELDS) {
    const channel = channelField as ThermocoupleField;
    const incoming = incomingThermocoupleCalibration.channels?.[channel];
    const fallback = baseThermocoupleCalibration.channels[channel];
    const safeIncoming = incoming ?? fallback;
    const normalized: ThermocoupleCalibrationChannel = {
      enabled: safeIncoming.enabled ?? fallback.enabled,
      gain: Number.isFinite(safeIncoming.gain) ? safeIncoming.gain : fallback.gain,
      offset: Number.isFinite(safeIncoming.offset) ? safeIncoming.offset : fallback.offset
    };
    thermocoupleChannels[channel] = normalized;
  }

  return {
    config: {
      ...config,
      outputs,
      armPreset: safeArmPreset,
      autosequenceTemplate,
      policy: {
        manualAllowsCritical:
          config.policy?.manualAllowsCritical ?? defaultConfig.policy.manualAllowsCritical,
        abortRequiresClear:
          config.policy?.abortRequiresClear ?? defaultConfig.policy.abortRequiresClear
      },
      pressureCalibration: {
        faultLowVoltage,
        channels
      },
      loadCellCalibration,
      thermocoupleCalibration: {
        channels: thermocoupleChannels
      }
    },
    warnings
  };
}

export class ControlEngine extends EventEmitter {
  private readonly configStore: ConfigStore;
  private readonly logger: CsvLogger;
  private readonly recorder: RecorderService;
  private readonly ecu: EcuClient;

  private config: StandConfig = cloneConfig(defaultConfig);
  private mode: StandMode = "SAFE";
  private abortActive = false;
  private outputs = new Map<string, OutputRuntimeState>();
  private telemetry: StandSnapshot["telemetry"] = null;
  private telemetryHistory: StandSnapshot["telemetryHistory"] = [];
  private faults: FaultEvent[] = [];
  private autoseq: StandSnapshot["autoseq"] = {
    running: false,
    currentStepIndex: -1,
    startedAtMs: null,
    message: "Idle"
  };
  private ports: StandSnapshot["ports"] = {
    connected: false,
    portPath: "",
    phase: "DISCONNECTED",
    transportOpen: false,
    lastTelemetryAtMs: null,
    lastError: null
  };
  private lowVoltageFaultActive = new Set<PressureCalibrationChannelId>();
  private lastLowVoltageSummaryMs = 0;
  private telemetryAggregateCount = 0;
  private telemetryAggregateStartMs = 0;
  private telemetryAggregateFields = new Map<keyof TelemetryPoint, TelemetryFieldAccumulator>();
  private lastTelemetrySnapshotMs = 0;

  private commandChain: Promise<void> = Promise.resolve();
  private autoseqTimer: NodeJS.Timeout | null = null;
  private autoseqEvents = compileAutosequenceWindows([], this.config.outputs);
  private muteEcuFaults = false;
  private disconnectExpected = false;

  constructor(configStore: ConfigStore, logger: CsvLogger, recorder: RecorderService, ecu: EcuClient = new EcuClient()) {
    super();
    this.configStore = configStore;
    this.logger = logger;
    this.recorder = recorder;
    this.ecu = ecu;
    this.wireDataSinks();
    this.wireSerialClient();
  }

  async initialize(): Promise<void> {
    const loaded = await this.configStore.load();
    const normalized = normalizeConfigLayout(loaded.config);
    this.config = standConfigSchema.parse({
      ...normalized.config,
      serial: {
        ...normalized.config.serial,
        baud:
          normalized.config.serial.baud === 115200
            ? defaultConfig.serial.baud
            : normalized.config.serial.baud,
        transportMode: "USB"
      }
    });
    this.resetRuntimeOutputs();
    this.ports.portPath = this.config.serial.portPath;
    if (loaded.warning) {
      this.pushFault("WARN", "CONTROL", loaded.warning, { persist: false });
    }
    for (const warning of normalized.warnings) {
      this.pushFault("WARN", "CONTROL", warning, { persist: false });
    }
    this.pushSnapshot();
  }

  private wireDataSinks(): void {
    this.logger.on("error", (message) => {
      this.pushFault("ERROR", "CONTROL", message, { persist: false });
    });
    this.recorder.on("error", (message) => {
      this.pushFault("ERROR", "CONTROL", message, { persist: false });
    });
  }

  private syncPortState(patch: Partial<StandSnapshot["ports"]> = {}): void {
    this.ports = {
      ...this.ports,
      ...patch,
      connected: patch.connected ?? this.ecu.ready,
      transportOpen: patch.transportOpen ?? this.ecu.connected,
      lastTelemetryAtMs:
        Object.prototype.hasOwnProperty.call(patch, "lastTelemetryAtMs")
          ? (patch.lastTelemetryAtMs ?? null)
          : this.ecu.lastTelemetryAtMs
    };
  }

  private buildSafeMode(config: StandConfig = this.config): StandMode {
    return this.abortActive && config.policy.abortRequiresClear ? "ABORTED_SAFE" : "SAFE";
  }

  private parseErrorMessage(err: unknown): string {
    if (err instanceof Error) return err.message;
    return String(err);
  }

  private requireValidatedConnection(action: string): void {
    if (!this.ecu.ready) {
      throw new Error(`ECU is not ready for ${action}`);
    }
  }

  private setDisconnectExpectation(expected: boolean): void {
    this.disconnectExpected = expected;
  }

  private async disconnectEcu(expected = true): Promise<void> {
    this.setDisconnectExpectation(expected);
    try {
      await this.ecu.disconnect();
    } finally {
      this.setDisconnectExpectation(false);
    }
  }

  private async runMutedEcuOperation<T>(task: () => Promise<T>, suppressFaults = true): Promise<T> {
    const previousMute = this.muteEcuFaults;
    const previousExpected = this.disconnectExpected;
    this.muteEcuFaults = suppressFaults;
    this.disconnectExpected = suppressFaults || previousExpected;
    try {
      return await task();
    } finally {
      this.muteEcuFaults = previousMute;
      this.disconnectExpected = previousExpected;
    }
  }

  private wireSerialClient(): void {
    this.ecu.on("transportOpen", () => {
      this.syncPortState({
        phase: "VALIDATING",
        portPath: this.ports.portPath || this.config.serial.portPath,
        connected: false,
        transportOpen: true,
        lastError: null
      });
      this.pushSnapshot();
    });

    this.ecu.on("transportClosed", () => {
      this.syncPortState({
        connected: false,
        transportOpen: false,
        phase: this.disconnectExpected ? "DISCONNECTED" : this.ports.phase === "ERROR" ? "ERROR" : "DISCONNECTED",
        lastTelemetryAtMs: this.ecu.lastTelemetryAtMs
      });
      this.pushSnapshot();
    });

    this.ecu.on("connected", () => {
      const reconnect = !this.ports.connected;
      this.syncPortState({
        connected: true,
        transportOpen: true,
        phase: "READY",
        lastError: null,
        lastTelemetryAtMs: this.ecu.lastTelemetryAtMs,
        portPath: this.ports.portPath || this.config.serial.portPath
      });
      this.resetTelemetryAggregation();
      if (reconnect) {
        const portLabel = this.ports.portPath || this.config.serial.portPath || "unknown";
        this.pushFault("INFO", "CONTROL", `ECU connected (${portLabel})`);
      } else {
        this.pushSnapshot();
      }
    });

    this.ecu.on("disconnected", () => {
      const wasConnected = this.ports.connected;
      this.syncPortState({
        connected: false,
        transportOpen: false,
        phase: this.disconnectExpected ? "DISCONNECTED" : "DISCONNECTED",
        lastTelemetryAtMs: this.ecu.lastTelemetryAtMs
      });
      this.lowVoltageFaultActive.clear();
      this.lastLowVoltageSummaryMs = 0;
      this.resetTelemetryAggregation();
      if (wasConnected && !this.disconnectExpected && !this.muteEcuFaults) {
        this.pushFault("WARN", "CONTROL", "ECU disconnected");
      } else {
        this.pushSnapshot();
      }
    });

    this.ecu.on("error", (message) => {
      this.syncPortState({
        phase: "ERROR",
        lastError: message,
        lastTelemetryAtMs: this.ecu.lastTelemetryAtMs
      });
      if (this.muteEcuFaults) {
        this.pushSnapshot();
        return;
      }
      this.pushFault("ERROR", "ECU", message);
    });

    this.ecu.on("telemetry", (frame) => {
      const calibratedPoint = this.applySensorCalibration(frame.point);
      const previousMode = this.mode;
      const previousAbort = this.abortActive;

      this.syncPortState({
        connected: true,
        transportOpen: true,
        phase: "READY",
        lastError: null,
        lastTelemetryAtMs: frame.timestampMs
      });
      this.telemetry = calibratedPoint;
      const displayUpdated = this.appendTelemetryHistorySample(calibratedPoint);
      this.logger.logTelemetry(calibratedPoint, this.mode);
      this.recorder.appendTelemetry(calibratedPoint, this.mode);
      this.checkLowVoltageFaults(calibratedPoint);

      if (frame.abort) {
        this.abortActive = true;
        this.mode = this.buildSafeMode();
        for (const output of this.config.outputs) {
          this.setOutputRuntime(output, false);
        }
      } else if (this.abortActive && this.config.policy.abortRequiresClear) {
        this.mode = "ABORTED_SAFE";
      } else if (!this.autoseq.running) {
        if (!this.config.policy.abortRequiresClear) {
          this.abortActive = false;
        }
        if (frame.manualMode) {
          this.mode = "MANUAL";
        } else if (frame.armed) {
          this.mode = "ARM";
        } else {
          this.mode = "SAFE";
        }
      }

      const modeChanged = previousMode !== this.mode || previousAbort !== this.abortActive;
      if (modeChanged) {
        this.pushTelemetrySnapshot(true);
      } else if (displayUpdated) {
        this.pushTelemetrySnapshot(false);
      }
    });
  }

  private resetTelemetryAggregation(): void {
    this.telemetryAggregateCount = 0;
    this.telemetryAggregateStartMs = 0;
    this.telemetryAggregateFields.clear();
  }

  private appendAggregateField(field: keyof TelemetryPoint, value: unknown): void {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const bucket = this.telemetryAggregateFields.get(field);
    if (bucket) {
      bucket.sum += value;
      bucket.count += 1;
      return;
    }
    this.telemetryAggregateFields.set(field, { sum: value, count: 1 });
  }

  private aggregateValue(field: keyof TelemetryPoint, fallback: number): number {
    const bucket = this.telemetryAggregateFields.get(field);
    if (!bucket || bucket.count <= 0) return fallback;
    return bucket.sum / bucket.count;
  }

  private appendTelemetryHistorySample(point: TelemetryPoint): boolean {
    if (this.telemetryAggregateCount === 0) {
      this.telemetryAggregateStartMs = point.timestampMs;
    }

    this.telemetryAggregateCount += 1;
    for (const field of DISPLAY_HISTORY_FIELDS) {
      this.appendAggregateField(field, point[field]);
    }

    const elapsedMs = point.timestampMs - this.telemetryAggregateStartMs;
    if (this.telemetryAggregateCount < TELEMETRY_AVG_WINDOW && elapsedMs < TELEMETRY_AVG_MAX_WINDOW_MS) {
      return false;
    }

    const averagedPoint: TelemetryPoint = {
      timestampMs: point.timestampMs,
      forceN: this.aggregateValue("forceN", point.forceN),
      pressureBar: this.aggregateValue("pressureBar", point.pressureBar),
      currentMa: this.aggregateValue("currentMa", point.currentMa),
      tempC: this.aggregateValue("tempC", point.tempC)
    };

    for (const field of DISPLAY_HISTORY_FIELDS) {
      if (field === "forceN" || field === "pressureBar" || field === "currentMa" || field === "tempC") continue;
      const averaged = this.aggregateValue(field, Number.NaN);
      if (Number.isFinite(averaged)) {
        averagedPoint[field] = averaged;
      }
    }

    this.telemetryHistory.push(averagedPoint);
    if (this.telemetryHistory.length > MAX_HISTORY_POINTS) {
      this.telemetryHistory.splice(0, this.telemetryHistory.length - MAX_HISTORY_POINTS);
    }
    this.resetTelemetryAggregation();
    return true;
  }

  private pushTelemetrySnapshot(force: boolean): void {
    const now = Date.now();
    if (!force && now - this.lastTelemetrySnapshotMs < TELEMETRY_SNAPSHOT_INTERVAL_MS) return;
    this.lastTelemetrySnapshotMs = now;
    this.pushSnapshot();
  }

  private setOutputRuntime(output: LogicalOutputConfig, coilEnergized: boolean): void {
    this.outputs.set(output.id, {
      outputId: output.id,
      coilEnergized,
      physicalOpen: computePhysicalOpen(output, coilEnergized)
    });
  }

  private resetRuntimeOutputs(): void {
    this.outputs.clear();
    for (const runtime of createInitialRuntimeOutputs(this.config)) {
      this.outputs.set(runtime.outputId, runtime);
    }
  }

  private applySensorCalibration(point: TelemetryPoint): TelemetryPoint {
    const calibrated: TelemetryPoint = { ...point };
    for (const channelId of PRESSURE_CALIBRATION_CHANNEL_IDS) {
      const voltageField = voltageFieldFromCalibrationChannel(channelId);
      const calibratedField = calibratedFieldFromCalibrationChannel(channelId);
      const rawVoltage = calibrated[voltageField];
      if (typeof rawVoltage !== "number" || !Number.isFinite(rawVoltage)) {
        delete calibrated[calibratedField];
        continue;
      }

      const channelCalibration = this.config.pressureCalibration.channels[channelId];
      const value = applyTwoPointCalibration(rawVoltage, channelCalibration);
      if (typeof value === "number" && Number.isFinite(value)) {
        calibrated[calibratedField] = value;
      } else {
        delete calibrated[calibratedField];
      }
    }

    const rawForce =
      typeof calibrated.forceRaw === "number" && Number.isFinite(calibrated.forceRaw)
        ? calibrated.forceRaw
        : calibrated.forceN;
    const forceCal = applyLoadCellCalibration(rawForce, this.config.loadCellCalibration);
    if (typeof forceCal === "number" && Number.isFinite(forceCal)) {
      calibrated.forceN = forceCal;
    }

    for (const tcField of THERMOCOUPLE_FIELDS) {
      const field = tcField as ThermocoupleField;
      const channelCalibration = this.config.thermocoupleCalibration.channels[field];
      const rawValue = calibrated[field];
      if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) continue;
      if (!channelCalibration.enabled) continue;
      const corrected = rawValue * channelCalibration.gain + channelCalibration.offset;
      if (Number.isFinite(corrected)) {
        calibrated[field] = corrected;
      }
    }

    const p1Cal = calibrated.p1Cal;
    if (
      !Number.isFinite(calibrated.pressureBar) &&
      typeof p1Cal === "number" &&
      Number.isFinite(p1Cal)
    ) {
      calibrated.pressureBar = p1Cal;
    }
    const p2Cal = calibrated.p2Cal;
    if (!Number.isFinite(calibrated.p2Bar) && typeof p2Cal === "number" && Number.isFinite(p2Cal)) {
      calibrated.p2Bar = p2Cal;
    }
    const p3Cal = calibrated.p3Cal;
    if (!Number.isFinite(calibrated.p3Bar) && typeof p3Cal === "number" && Number.isFinite(p3Cal)) {
      calibrated.p3Bar = p3Cal;
    }
    const p4Cal = calibrated.p4Cal;
    if (!Number.isFinite(calibrated.p4Bar) && typeof p4Cal === "number" && Number.isFinite(p4Cal)) {
      calibrated.p4Bar = p4Cal;
    }
    const p5Cal = calibrated.p5Cal;
    if (!Number.isFinite(calibrated.p5Bar) && typeof p5Cal === "number" && Number.isFinite(p5Cal)) {
      calibrated.p5Bar = p5Cal;
    }
    const p6Cal = calibrated.p6Cal;
    if (!Number.isFinite(calibrated.p6Bar) && typeof p6Cal === "number" && Number.isFinite(p6Cal)) {
      calibrated.p6Bar = p6Cal;
    }
    const p7Cal = calibrated.p7Cal;
    if (!Number.isFinite(calibrated.p7Bar) && typeof p7Cal === "number" && Number.isFinite(p7Cal)) {
      calibrated.p7Bar = p7Cal;
    }

    const tc1 = calibrated.tc1C;
    if (typeof tc1 === "number" && Number.isFinite(tc1)) {
      calibrated.tempC = tc1;
    }

    return calibrated;
  }

  private checkLowVoltageFaults(point: TelemetryPoint): void {
    if (!this.ports.connected) {
      this.lowVoltageFaultActive.clear();
      this.lastLowVoltageSummaryMs = 0;
      return;
    }

    const hadActiveFaults = this.lowVoltageFaultActive.size > 0;
    const threshold = Math.max(0, this.config.pressureCalibration.faultLowVoltage);
    for (const channelId of PRESSURE_CALIBRATION_CHANNEL_IDS) {
      const voltageField = voltageFieldFromCalibrationChannel(channelId);
      const rawVoltage = point[voltageField];
      if (typeof rawVoltage !== "number" || !Number.isFinite(rawVoltage)) {
        this.lowVoltageFaultActive.delete(channelId);
        continue;
      }

      const isLow = rawVoltage <= threshold + PRESSURE_FAULT_EPSILON;
      if (isLow) {
        this.lowVoltageFaultActive.add(channelId);
      } else {
        this.lowVoltageFaultActive.delete(channelId);
      }
    }

    const lowChannels = [...this.lowVoltageFaultActive];
    const lowCount = lowChannels.length;
    const now = Date.now();

    if (lowCount === 0) {
      if (hadActiveFaults && now - this.lastLowVoltageSummaryMs >= LOW_VOLTAGE_LOG_INTERVAL_MS / 2) {
        this.pushFault("INFO", "ECU", "Pressure sensor low-voltage condition cleared");
        this.lastLowVoltageSummaryMs = now;
      }
      return;
    }

    const shouldLogSummary = !hadActiveFaults || now - this.lastLowVoltageSummaryMs >= LOW_VOLTAGE_LOG_INTERVAL_MS;
    if (!shouldLogSummary) return;

    this.pushFault("WARN", "ECU", `Low-voltage on ${lowCount} pressure channels (${lowChannels.join(", ")})`);
    this.lastLowVoltageSummaryMs = now;
  }

  private appendRecordedEvent(event: RecordedEvent): void {
    this.recorder.appendEvent(event);
  }

  private assertSafeModeForDataActions(action: string): void {
    if (this.mode !== "SAFE") {
      throw new Error(`${action} is only available in SAFE mode`);
    }
  }

  private enqueueCommand<T>(task: () => Promise<T>): Promise<T> {
    const next = this.commandChain.then(task, task);
    this.commandChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private pushFault(
    level: FaultEvent["level"],
    source: FaultEvent["source"],
    message: string,
    options: { persist?: boolean } = {}
  ): void {
    const fault: FaultEvent = {
      timestampMs: Date.now(),
      level,
      source,
      message
    };
    this.faults = [...this.faults, fault].slice(-MAX_FAULTS);
    if (options.persist !== false) {
      this.logger.logEvent(fault);
      this.recorder.appendFault(fault);
    }
    this.emit("fault", fault);
    this.pushSnapshot();
  }

  private pushSnapshot(): void {
    this.emit("snapshot", this.getSnapshot().snapshot);
  }

  getSnapshot(): IpcGetSnapshotResponse {
    return {
      session: this.logger.session,
      snapshot: {
        mode: this.mode,
        abortActive: this.abortActive,
        outputs: this.config.outputs.map((output) => {
          return (
            this.outputs.get(output.id) ?? {
              outputId: output.id,
              coilEnergized: false,
              physicalOpen: computePhysicalOpen(output, false)
            }
          );
        }),
        telemetry: this.telemetry,
        telemetryHistory: this.telemetryHistory,
        recording: this.recorder.getState(),
        config: cloneConfig(this.config),
        ports: { ...this.ports },
        autoseq: { ...this.autoseq },
        faults: [...this.faults],
        updatedAtMs: Date.now()
      }
    };
  }

  async listSerialPorts(): Promise<SerialPortInfo[]> {
    return LineSerialPort.listPorts();
  }

  private static isIgnoredHostPort(path: string): boolean {
    return (
      path.includes("Bluetooth-Incoming-Port") ||
      path.includes("debug-console") ||
      path.includes("wlan-debug")
    );
  }

  private static pathVariants(path: string): string[] {
    const out = [path];
    if (path.startsWith("/dev/tty.")) {
      out.push(`/dev/cu.${path.slice("/dev/tty.".length)}`);
    } else if (path.startsWith("/dev/cu.")) {
      out.push(`/dev/tty.${path.slice("/dev/cu.".length)}`);
    }
    return out;
  }

  private static looksLikePreferredControlPort(port: SerialPortInfo): boolean {
    const vendorId = (port.vendorId ?? "").toLowerCase();
    if (vendorId === "16c0" || vendorId === "2341" || vendorId === "2a03") return true;

    const manufacturer = (port.manufacturer ?? "").toLowerCase();
    if (
      manufacturer.includes("teensy") ||
      manufacturer.includes("pjrc") ||
      manufacturer.includes("arduino")
    ) {
      return true;
    }

    const path = port.path.toLowerCase();
    if (path.includes("usbmodem") || path.includes("usbserial")) return true;
    return false;
  }

  private buildConnectCandidates(configuredPath: string, ports: SerialPortInfo[]): string[] {
    const availablePaths = ports.map((p) => p.path);
    const candidates: string[] = [];

    const pushUnique = (path: string) => {
      if (!availablePaths.includes(path)) return;
      if (ControlEngine.isIgnoredHostPort(path)) return;
      if (candidates.includes(path)) return;
      candidates.push(path);
    };

    if (configuredPath) {
      for (const variant of ControlEngine.pathVariants(configuredPath)) {
        pushUnique(variant);
      }
    }

    for (const port of ports.filter(ControlEngine.looksLikePreferredControlPort)) {
      pushUnique(port.path);
    }

    for (const path of availablePaths) {
      pushUnique(path);
    }

    return candidates;
  }

  async connectPorts(): Promise<void> {
    await this.enqueueCommand(async () => {
      const { portPath, baud } = this.config.serial;
      const ports = await LineSerialPort.listPorts();
      const candidates = this.buildConnectCandidates(portPath, ports);

      if (candidates.length === 0) {
        this.syncPortState({
          phase: "ERROR",
          connected: false,
          transportOpen: false,
          lastError: "No usable serial ports found"
        });
        this.pushFault("WARN", "CONTROL", "No usable serial ports found");
        this.pushSnapshot();
        return;
      }

      if (this.ecu.connected) {
        await this.runMutedEcuOperation(async () => {
          await this.disconnectEcu(true);
        });
      }

      let connectedPath: string | null = null;
      let lastError = "";

      for (const candidate of candidates) {
        this.syncPortState({
          phase: "OPENING",
          portPath: candidate,
          connected: false,
          transportOpen: false,
          lastError: null,
          lastTelemetryAtMs: null
        });
        this.pushSnapshot();
        try {
          await this.runMutedEcuOperation(async () => {
            await this.ecu.connect(candidate, baud);
          });
          connectedPath = candidate;
          break;
        } catch (err) {
          lastError = this.parseErrorMessage(err);
          this.syncPortState({
            phase: "ERROR",
            portPath: candidate,
            connected: false,
            transportOpen: false,
            lastError
          });
        }
      }

      if (!connectedPath) {
        this.pushFault(
          "ERROR",
          "ECU",
          `Connect failed for ports [${candidates.join(", ")}]: ${lastError || "unknown error"}`
        );
        this.pushSnapshot();
        return;
      }

      this.syncPortState({
        portPath: connectedPath,
        phase: "READY",
        connected: true,
        transportOpen: true,
        lastError: null
      });

      if (connectedPath !== portPath) {
        const nextConfig = {
          ...this.config,
          serial: {
            ...this.config.serial,
            portPath: connectedPath
          }
        };

        try {
          await this.configStore.save(nextConfig);
          this.config = nextConfig;
          this.pushFault("INFO", "CONTROL", `Auto-selected ECU port ${connectedPath}`);
        } catch (err) {
          this.pushFault(
            "WARN",
            "CONTROL",
            `Connected on ${connectedPath}, but failed to save config: ${this.parseErrorMessage(err)}`
          );
        }
      }

      this.pushSnapshot();
    });
  }

  async disconnectPorts(): Promise<void> {
    await this.enqueueCommand(async () => {
      await this.runMutedEcuOperation(async () => {
        await this.disconnectEcu(true);
      });
      this.syncPortState({
        phase: "DISCONNECTED",
        connected: false,
        transportOpen: false,
        portPath: this.config.serial.portPath,
        lastError: null
      });
      this.pushSnapshot();
    });
  }

  private ensureOutput(outputId: string): LogicalOutputConfig {
    const output = this.config.outputs.find((o) => o.id === outputId);
    if (!output) throw new Error(`Unknown output '${outputId}'`);
    return output;
  }

  private assertOutputAllowed(output: LogicalOutputConfig, mode: StandMode = this.mode): void {
    if (!output.critical) return;
    const allowed = isCriticalActionAllowed(mode, this.config.policy.manualAllowsCritical);
    if (!allowed) {
      throw new Error(`Output '${output.name}' is restricted to ARM/AUTOSEQ`);
    }
  }

  private async writeOutputCoil(output: LogicalOutputConfig, coilEnergized: boolean): Promise<void> {
    if (!this.ecu.ready) {
      throw new Error("ECU is not ready");
    }

    await this.ecu.setRelay(output.address.channel, coilEnergized);
    this.setOutputRuntime(output, coilEnergized);
  }

  private async setOutputValueInternal(
    outputId: string,
    payload: { open?: boolean; coilEnergized?: boolean },
    source: RecordedEvent["source"] = "CONTROL",
    message?: string,
    options: {
      skipPolicy?: boolean;
      modeOverride?: StandMode;
      outputConfig?: LogicalOutputConfig;
    } = {}
  ): Promise<void> {
    const output = options.outputConfig ?? this.ensureOutput(outputId);
    const eventMode = options.modeOverride ?? this.mode;
    if (!options.skipPolicy) {
      this.assertOutputAllowed(output, eventMode);
    }

    let coilEnergized: boolean;
    if (typeof payload.coilEnergized === "boolean") {
      coilEnergized = payload.coilEnergized;
    } else if (typeof payload.open === "boolean") {
      coilEnergized = desiredOpenToCoil(output, payload.open);
    } else {
      throw new Error("No output state provided");
    }

    const cmdEvent: RecordedEvent = {
      tsMs: Date.now(),
      kind: "OUTPUT_CMD",
      source,
      outputId: output.id,
      channel: output.address.channel,
      coilEnergized,
      physicalOpen: computePhysicalOpen(output, coilEnergized),
      mode: eventMode
    };
    if (message) cmdEvent.message = message;
    this.appendRecordedEvent(cmdEvent);

    await this.writeOutputCoil(output, coilEnergized);

    const runtime = this.outputs.get(output.id);
    const stateEvent: RecordedEvent = {
      tsMs: Date.now(),
      kind: "OUTPUT_STATE",
      source,
      outputId: output.id,
      channel: output.address.channel,
      coilEnergized: runtime?.coilEnergized ?? coilEnergized,
      physicalOpen: runtime?.physicalOpen ?? computePhysicalOpen(output, coilEnergized),
      mode: eventMode
    };
    if (message) stateEvent.message = message;
    this.appendRecordedEvent(stateEvent);
  }

  async setOutputValue(
    outputId: string,
    payload: { open?: boolean; coilEnergized?: boolean }
  ): Promise<void> {
    await this.enqueueCommand(async () => {
      this.requireValidatedConnection("output control");
      await this.setOutputValueInternal(outputId, payload, "CONTROL", "manual");
      this.pushSnapshot();
    });
  }

  private async applyActions(
    actions: AutoseqAction[],
    options: {
      source?: RecordedEvent["source"];
      message?: string;
      modeOverride?: StandMode;
      skipPolicy?: boolean;
    } = {}
  ): Promise<void> {
    const source = options.source ?? "AUTOSEQ";
    const message = options.message ?? "autoseq";
    for (const action of actions) {
      if (action.kind === "SET_COIL") {
        await this.setOutputValueInternal(
          action.outputId,
          { coilEnergized: action.energized },
          source,
          message,
          options
        );
      } else {
        await this.setOutputValueInternal(action.outputId, { open: action.open }, source, message, options);
      }
    }
  }

  private syncSafeRuntime(outputs: LogicalOutputConfig[], mode: StandMode, message: string): void {
    const now = Date.now();
    for (const output of outputs) {
      this.setOutputRuntime(output, false);
      const runtime = this.outputs.get(output.id);
      this.appendRecordedEvent({
        tsMs: now,
        kind: "OUTPUT_STATE",
        source: "CONTROL",
        outputId: output.id,
        channel: output.address.channel,
        coilEnergized: runtime?.coilEnergized ?? false,
        physicalOpen: runtime?.physicalOpen ?? computePhysicalOpen(output, false),
        mode,
        message
      });
    }
  }

  private async applySafeOutputsFor(
    outputs: LogicalOutputConfig[],
    options: { modeOverride?: StandMode; message?: string; allowOfflineLocal?: boolean } = {}
  ): Promise<void> {
    const mode = options.modeOverride ?? this.mode;
    const message = options.message ?? "safe_outputs";
    const allowOfflineLocal = options.allowOfflineLocal ?? true;
    if (!this.ecu.ready) {
      if (!allowOfflineLocal) {
        throw new Error("ECU is not connected");
      }
      this.syncSafeRuntime(outputs, mode, `${message}_offline`);
      return;
    }

    for (const output of outputs) {
      await this.ecu.setRelay(output.address.channel, false);
      this.setOutputRuntime(output, false);
      const runtime = this.outputs.get(output.id);
      this.appendRecordedEvent({
        tsMs: Date.now(),
        kind: "OUTPUT_STATE",
        source: "CONTROL",
        outputId: output.id,
        channel: output.address.channel,
        coilEnergized: runtime?.coilEnergized ?? false,
        physicalOpen: runtime?.physicalOpen ?? computePhysicalOpen(output, false),
        mode,
        message
      });
    }
  }

  private async applySafeOutputs(
    options: { modeOverride?: StandMode; message?: string; allowOfflineLocal?: boolean } = {}
  ): Promise<void> {
    await this.applySafeOutputsFor(this.config.outputs, options);
  }

  private async transitionHardwareToSafe(
    outputs: LogicalOutputConfig[],
    options: { modeOverride?: StandMode; message?: string; allowOfflineLocal?: boolean } = {}
  ): Promise<void> {
    await this.applySafeOutputsFor(outputs, options);
    if (!this.ecu.ready) return;
    await this.ecu.setManualMode(false);
    await this.ecu.disarm();
  }

  async setMode(mode: ModeCommand): Promise<void> {
    await this.enqueueCommand(async () => {
      if (!modeIsValid(mode)) throw new Error(`Invalid mode: ${mode}`);
      if (this.autoseq.running) {
        throw new Error("Cannot change mode while autosequence is running");
      }
      if (this.abortActive && this.config.policy.abortRequiresClear && mode !== "SAFE") {
        throw new Error("Abort is active; clear abort before leaving SAFE");
      }
      const prevMode = this.mode;

      if (mode === "SAFE") {
        await this.transitionHardwareToSafe(this.config.outputs, {
          modeOverride: prevMode,
          message: "safe_outputs",
          allowOfflineLocal: true
        });
        this.mode = this.buildSafeMode();
      } else if (mode === "MANUAL") {
        this.requireValidatedConnection("MANUAL mode");
        try {
          await this.applySafeOutputs({
            modeOverride: prevMode,
            message: "manual_entry_safe",
            allowOfflineLocal: false
          });
          await this.ecu.disarm();
          await this.ecu.setManualMode(true);
          this.mode = "MANUAL";
        } catch (err) {
          try {
            await this.transitionHardwareToSafe(this.config.outputs, {
              modeOverride: prevMode,
              message: "manual_recovery_safe",
              allowOfflineLocal: false
            });
            this.mode = this.buildSafeMode();
          } catch (recoveryErr) {
            this.pushFault(
              "ERROR",
              "CONTROL",
              `MANUAL recovery failed: ${this.parseErrorMessage(recoveryErr)}`,
              { persist: false }
            );
            this.mode = prevMode;
          }
          throw err;
        }
      } else if (mode === "ARM") {
        this.requireValidatedConnection("ARM mode");
        try {
          await this.applySafeOutputs({
            modeOverride: prevMode,
            message: "arm_entry_safe",
            allowOfflineLocal: false
          });
          await this.ecu.setManualMode(false);
          await this.ecu.arm();
          await this.applyActions(this.config.armPreset, {
            source: "CONTROL",
            message: "arm_preset",
            modeOverride: "ARM",
            skipPolicy: true
          });
          this.mode = "ARM";
        } catch (err) {
          try {
            await this.transitionHardwareToSafe(this.config.outputs, {
              modeOverride: prevMode,
              message: "arm_recovery_safe",
              allowOfflineLocal: false
            });
            this.mode = this.buildSafeMode();
          } catch (recoveryErr) {
            this.pushFault(
              "ERROR",
              "CONTROL",
              `ARM recovery failed: ${this.parseErrorMessage(recoveryErr)}`,
              { persist: false }
            );
            this.mode = prevMode;
          }
          throw err;
        }
      }

      if (!this.config.policy.abortRequiresClear) {
        this.abortActive = false;
        if (this.mode === "ABORTED_SAFE") {
          this.mode = "SAFE";
        }
      }

      this.appendRecordedEvent({
        tsMs: Date.now(),
        kind: "MODE_CHANGE",
        source: "CONTROL",
        mode: this.mode,
        message: `${prevMode}->${this.mode}`
      });

      this.pushSnapshot();
    });
  }

  async abort(): Promise<void> {
    await this.enqueueCommand(async () => {
      const previousMode = this.mode;
      this.stopAutosequenceInternal("Aborted by operator");
      if (this.ecu.ready) {
        try {
          await this.ecu.seqStop();
        } catch {
          // Continue with abort handling even if seq-stop fails.
        }
      }
      let safeTransition = false;
      let faultMessage = "Abort command path unavailable";
      let eventMessage = "operator_abort_failed";

      if (this.ecu.ready) {
        try {
          await this.ecu.abort();
          safeTransition = true;
          eventMessage = "operator_abort";
          faultMessage = "Abort executed; stand transitioned to safe output state";
        } catch (abortErr) {
          const abortMessage = this.parseErrorMessage(abortErr);
          try {
            await this.applySafeOutputs({
              modeOverride: previousMode,
              message: "abort_relay_fallback",
              allowOfflineLocal: false
            });
            safeTransition = true;
            eventMessage = "operator_abort_relay_fallback";
            faultMessage = `Abort command failed; relay-off fallback executed (${abortMessage})`;
          } catch (fallbackErr) {
            faultMessage = `Abort command failed (${abortMessage}) and relay-off fallback failed (${this.parseErrorMessage(fallbackErr)})`;
          }
        }
      }

      if (!safeTransition) {
        this.syncPortState({
          phase: "ERROR",
          lastError: faultMessage
        });
        this.appendRecordedEvent({
          tsMs: Date.now(),
          kind: "ABORT",
          source: "CONTROL",
          mode: previousMode,
          message: eventMessage
        });
        this.pushFault("ERROR", "CONTROL", faultMessage, { persist: false });
        throw new Error(faultMessage);
      }

      this.abortActive = true;
      this.mode = this.buildSafeMode();
      this.resetRuntimeOutputs();
      this.appendRecordedEvent({
        tsMs: Date.now(),
        kind: "ABORT",
        source: "CONTROL",
        mode: this.mode,
        message: eventMessage
      });

      this.pushFault("WARN", "CONTROL", faultMessage);
      this.pushSnapshot();
    });
  }

  async clearAbort(): Promise<void> {
    await this.enqueueCommand(async () => {
      if (this.ecu.ready) {
        await this.ecu.clearAbort();
      }
      this.abortActive = false;
      if (this.mode === "ABORTED_SAFE") this.mode = "SAFE";
      this.appendRecordedEvent({
        tsMs: Date.now(),
        kind: "CLEAR_ABORT",
        source: "CONTROL",
        mode: this.mode,
        message: "operator_clear_abort"
      });
      this.pushSnapshot();
    });
  }

  async startAutosequence(sequence: AutosequenceWindow[] | null): Promise<void> {
    await this.enqueueCommand(async () => {
      if (this.autoseq.running) throw new Error("Autosequence already running");
      if (this.mode !== "ARM") throw new Error("Autosequence can only start in ARM mode");
      if (this.abortActive && this.config.policy.abortRequiresClear) {
        throw new Error("Abort active. Clear abort before starting autosequence.");
      }
      this.requireValidatedConnection("autosequence start");

      const windows = sequence && sequence.length > 0 ? sequence : this.config.autosequenceTemplate;
      this.validateAutosequence(windows);
      const compiledEvents = compileAutosequenceWindows(windows, this.config.outputs);
      if (compiledEvents.length === 0) {
        throw new Error("Autosequence produced no runnable events");
      }

      await this.ecu.seqStart();

      this.autoseq.running = true;
      this.autoseq.currentStepIndex = -1;
      this.autoseq.startedAtMs = Date.now();
      this.autoseq.message = "Starting";
      this.mode = "AUTOSEQ_RUNNING";
      this.autoseqEvents = compiledEvents;
      this.appendRecordedEvent({
        tsMs: Date.now(),
        kind: "AUTOSEQ_STATE",
        source: "AUTOSEQ",
        mode: this.mode,
        status: "starting",
        message: `windows=${windows.length}`
      });

      this.scheduleNextAutosequenceEvent();
      this.pushSnapshot();
    });
  }

  private validateAutosequence(windows: AutosequenceWindow[]): void {
    if (windows.length === 0) throw new Error("Autosequence is empty");

    for (const window of windows) {
      if (window.startAtMs < 0) throw new Error(`Negative start time in window '${window.name}'`);
      if (window.durationMs <= 0) throw new Error(`Non-positive duration in window '${window.name}'`);
      const output = this.ensureOutput(window.outputId);
      if (output.critical === true) {
        const allowed = isCriticalActionAllowed("AUTOSEQ_RUNNING", false);
        if (!allowed) {
          throw new Error(`Critical action '${output.name}' rejected by policy`);
        }
      }
    }

    const conflicts = findAutosequenceWindowConflicts(windows);
    if (conflicts.length > 0) {
      const first = conflicts[0];
      if (!first) {
        throw new Error("Autosequence windows overlap");
      }
      const conflictOutput = this.ensureOutput(first.outputId);
      throw new Error(`Autosequence windows overlap on '${conflictOutput.name}'`);
    }
  }

  private async applyAutosequenceEvent(
    event: ReturnType<typeof compileAutosequenceWindows>[number]
  ): Promise<void> {
    for (const action of event.actions) {
      const output = this.ensureOutput(action.outputId);
      if (isValve(output)) {
        await this.setOutputValueInternal(
          action.outputId,
          { open: action.active },
          "AUTOSEQ",
          event.name,
          {
            modeOverride: "AUTOSEQ_RUNNING",
            skipPolicy: true,
            outputConfig: output
          }
        );
        continue;
      }

      await this.setOutputValueInternal(
        action.outputId,
        { coilEnergized: action.active },
        "AUTOSEQ",
        event.name,
        {
          modeOverride: "AUTOSEQ_RUNNING",
          skipPolicy: true,
          outputConfig: output
        }
      );
    }
  }

  private scheduleNextAutosequenceEvent(): void {
    if (!this.autoseq.running) return;

    const nextIndex = this.autoseq.currentStepIndex + 1;
    if (nextIndex >= this.autoseqEvents.length) {
      void this.enqueueCommand(async () => {
        this.autoseq.running = false;
        this.autoseq.currentStepIndex = this.autoseqEvents.length - 1;
        this.autoseq.message = "Completed";
        this.mode = "ARM";
        if (this.ecu.ready) {
          await this.ecu.seqStop();
          await this.ecu.arm();
        }
        this.appendRecordedEvent({
          tsMs: Date.now(),
          kind: "AUTOSEQ_STATE",
          source: "AUTOSEQ",
          status: "completed",
          mode: this.mode
        });
        this.pushSnapshot();
      });
      return;
    }

    const event = this.autoseqEvents[nextIndex];
    if (!event) {
      this.pushFault("ERROR", "CONTROL", `Autosequence missing step index ${nextIndex}`);
      void this.abort();
      return;
    }

    this.autoseq.currentStepIndex = nextIndex;
    this.autoseq.message = `Pending: ${event.name}`;
    this.appendRecordedEvent({
      tsMs: Date.now(),
      kind: "AUTOSEQ_STEP",
      source: "AUTOSEQ",
      stepId: event.id,
      stepName: event.name,
      status: "pending",
      mode: this.mode
    });
    this.pushSnapshot();

    const startedAtMs = this.autoseq.startedAtMs ?? Date.now();
    const delayMs = Math.max(0, startedAtMs + event.atMs - Date.now());
    this.autoseqTimer = setTimeout(() => {
      void this.enqueueCommand(async () => {
        if (!this.autoseq.running) return;

        this.autoseq.message = `Running: ${event.name}`;
        this.appendRecordedEvent({
          tsMs: Date.now(),
          kind: "AUTOSEQ_STEP",
          source: "AUTOSEQ",
          stepId: event.id,
          stepName: event.name,
          status: "running",
          mode: this.mode
        });
        this.logger.logAutoseq(event.id, event.name, "running");
        await this.applyAutosequenceEvent(event);
        this.logger.logAutoseq(event.id, event.name, "done");
        this.appendRecordedEvent({
          tsMs: Date.now(),
          kind: "AUTOSEQ_STEP",
          source: "AUTOSEQ",
          stepId: event.id,
          stepName: event.name,
          status: "done",
          mode: this.mode
        });
        this.autoseq.message = `Done: ${event.name}`;
        this.pushSnapshot();

        this.scheduleNextAutosequenceEvent();
      }).catch((err) => {
        this.pushFault("ERROR", "CONTROL", `Autosequence step failed: ${String(err)}`);
        void this.abort();
      });
    }, delayMs);
  }

  private stopAutosequenceInternal(message: string): void {
    if (this.autoseqTimer) {
      clearTimeout(this.autoseqTimer);
      this.autoseqTimer = null;
    }
    this.autoseq.running = false;
    this.autoseq.message = message;
    this.autoseq.currentStepIndex = -1;
    this.autoseq.startedAtMs = null;
    this.autoseqEvents = [];
  }

  async stopAutosequence(): Promise<void> {
    await this.enqueueCommand(async () => {
      this.stopAutosequenceInternal("Stopped by operator");
      this.mode = "ARM";
      if (this.ecu.ready) {
        await this.ecu.seqStop();
        await this.ecu.arm();
      }
      this.appendRecordedEvent({
        tsMs: Date.now(),
        kind: "AUTOSEQ_STATE",
        source: "AUTOSEQ",
        status: "stopped",
        mode: this.mode,
        message: "operator_stop"
      });
      this.pushSnapshot();
    });
  }

  async updateAutosequenceTemplate(windows: AutosequenceWindow[]): Promise<void> {
    await this.enqueueCommand(async () => {
      this.validateAutosequence(windows);
      this.config = {
        ...this.config,
        autosequenceTemplate: JSON.parse(JSON.stringify(windows)) as AutosequenceWindow[]
      };
      await this.configStore.save(this.config);
      this.pushSnapshot();
    });
  }

  async updateConfig(nextConfig: StandConfig): Promise<void> {
    await this.enqueueCommand(async () => {
      const parsed = standConfigSchema.parse(nextConfig);
      const normalized = normalizeConfigLayout({
        ...parsed,
        serial: {
          ...parsed.serial,
          transportMode: "USB"
        }
      });
      const nextStoredConfig = standConfigSchema.parse(normalized.config);
      const previousConfig = this.config;
      const previousOutputs = previousConfig.outputs.map((output) => ({
        ...output,
        address: { ...output.address }
      }));

      this.stopAutosequenceInternal("Stopped for config update");
      if (this.ecu.ready) {
        await this.transitionHardwareToSafe(previousOutputs, {
          modeOverride: this.mode,
          message: "config_update_safe",
          allowOfflineLocal: false
        });
      } else {
        await this.applySafeOutputsFor(previousOutputs, {
          allowOfflineLocal: true,
          message: "config_update_safe",
          modeOverride: this.mode
        });
      }
      this.mode = this.buildSafeMode(previousConfig);
      this.resetRuntimeOutputs();
      this.lowVoltageFaultActive.clear();
      this.lastLowVoltageSummaryMs = 0;

      await this.configStore.save(nextStoredConfig);
      this.config = nextStoredConfig;
      if (!this.config.policy.abortRequiresClear) {
        this.abortActive = false;
      }
      this.mode = this.buildSafeMode();
      if (!this.ports.connected) {
        this.syncPortState({
          portPath: this.config.serial.portPath
        });
      }

      this.resetRuntimeOutputs();
      for (const warning of normalized.warnings) {
        this.pushFault("WARN", "CONTROL", warning, { persist: false });
      }
      this.pushSnapshot();
    });
  }

  async clearFaults(): Promise<void> {
    await this.enqueueCommand(async () => {
      this.faults = [];
      this.pushSnapshot();
    });
  }

  async startRecording(): Promise<void> {
    await this.enqueueCommand(async () => {
      this.recorder.clearLastError();
      await this.recorder.start(this.config.outputs);
      this.pushFault("INFO", "CONTROL", "Recording started");
      this.pushSnapshot();
    });
  }

  async stopRecording(): Promise<void> {
    await this.enqueueCommand(async () => {
      await this.recorder.stop();
      this.pushFault("INFO", "CONTROL", "Recording stopped");
      this.pushSnapshot();
    });
  }

  async exportRecording(recordingId: string, targetFilePath: string): Promise<ExportRecordingResult> {
    return this.enqueueCommand(async () => {
      this.assertSafeModeForDataActions("Export");
      const state = this.recorder.getState();
      if (state.active) {
        throw new Error("Stop recording before exporting");
      }
      const selectedId = recordingId || state.recordingId;
      if (!selectedId) {
        throw new Error("No recording available to export");
      }
      const result = await this.recorder.exportRecording(selectedId, targetFilePath);
      if (!result.ok) {
        throw new Error(result.error || "Export failed");
      }
      this.pushFault("INFO", "CONTROL", `Recording exported: ${result.path}`);
      this.pushSnapshot();
      return result;
    });
  }

  async listRecordings(): Promise<RecordingSummary[]> {
    return this.recorder.listRecordings();
  }

  async importReplay(filePath: string): Promise<ImportReplayResult> {
    return this.enqueueCommand(async () => {
      this.assertSafeModeForDataActions("Replay import");
      const result = await this.recorder.importReplay(filePath);
      if (!result.ok) {
        throw new Error(result.error || "Replay import failed");
      }
      this.pushFault("INFO", "CONTROL", `Replay imported: ${path.basename(filePath)}`);
      this.pushSnapshot();
      return result;
    });
  }

  async getReplayData(replayId: string): Promise<ReplayData> {
    return this.enqueueCommand(async () => {
      this.assertSafeModeForDataActions("Replay");
      return this.recorder.getReplayData(replayId);
    });
  }

  async shutdown(): Promise<void> {
    this.stopAutosequenceInternal("Shutting down");
    if (this.recorder.getState().active) {
      await this.recorder.stop();
    }
    await this.runMutedEcuOperation(async () => {
      await this.disconnectEcu(true);
    });
    await this.logger.close();
  }

  on<K extends keyof ControlEngineEvents>(eventName: K, listener: ControlEngineEvents[K]): this {
    return super.on(eventName, listener);
  }
}
