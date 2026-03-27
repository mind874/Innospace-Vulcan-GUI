export type StandMode =
  | "SAFE"
  | "MANUAL"
  | "ARM"
  | "AUTOSEQ_RUNNING"
  | "ABORTED_SAFE";

export type ValveType = "NO" | "NC";

export type OutputKind = "VALVE" | "SPARK" | "SPARE";

export type OutputRole =
  | "GOX_MAIN"
  | "CH4_MAIN"
  | "PRESS_1"
  | "PRESS_2"
  | "SPARK_POWER"
  | "GENERIC";

export type PressureCalibrationChannelId =
  | "p1_v"
  | "p2_v"
  | "p3_v"
  | "p4_v"
  | "p5_v"
  | "p6_v"
  | "p7_v"
  | "p8_v"
  | "p9_v";

export type PressureVoltageField =
  | "p1V"
  | "p2V"
  | "p3V"
  | "p4V"
  | "p5V"
  | "p6V"
  | "p7V"
  | "p8V"
  | "p9V";

export type PressureCalibratedField =
  | "p1Cal"
  | "p2Cal"
  | "p3Cal"
  | "p4Cal"
  | "p5Cal"
  | "p6Cal"
  | "p7Cal"
  | "p8Cal"
  | "p9Cal";

export type ThermocoupleField = "tc1C" | "tc2C" | "tc3C" | "tc4C";

export interface RelayAddress {
  channel: number;
}

export interface LogicalOutputConfig {
  id: string;
  name: string;
  kind: OutputKind;
  valveType?: ValveType | undefined;
  role: OutputRole;
  address: RelayAddress;
  critical: boolean;
}

export interface SerialConfig {
  portPath: string;
  baud: number;
  transportMode: "USB";
}

export interface ControlPolicy {
  manualAllowsCritical: boolean;
  abortRequiresClear: boolean;
}

export interface PressureCalibrationChannel {
  enabled: boolean;
  voltageLow: number;
  valueLow: number;
  voltageHigh: number;
  valueHigh: number;
  unit: string;
}

export type PressureCalibrationMap = Record<PressureCalibrationChannelId, PressureCalibrationChannel>;

export interface PressureCalibrationConfig {
  faultLowVoltage: number;
  channels: PressureCalibrationMap;
}

export interface LoadCellCalibrationConfig {
  enabled: boolean;
  mode: "TWO_POINT" | "PIECEWISE";
  rawLow: number;
  valueLow: number;
  rawHigh: number;
  valueHigh: number;
  points: LoadCellCalibrationPoint[];
  unit: string;
}

export interface LoadCellCalibrationPoint {
  id: string;
  raw: number;
  value: number;
}

export interface ThermocoupleCalibrationChannel {
  enabled: boolean;
  gain: number;
  offset: number;
}

export type ThermocoupleCalibrationMap = Record<ThermocoupleField, ThermocoupleCalibrationChannel>;

export interface ThermocoupleCalibrationConfig {
  channels: ThermocoupleCalibrationMap;
}

export interface AutoseqActionSetValve {
  kind: "SET_VALVE_POSITION";
  outputId: string;
  open: boolean;
}

export interface AutoseqActionSetCoil {
  kind: "SET_COIL";
  outputId: string;
  energized: boolean;
}

export type AutoseqAction = AutoseqActionSetValve | AutoseqActionSetCoil;

export interface AutosequenceWindow {
  id: string;
  name: string;
  outputId: string;
  startAtMs: number;
  durationMs: number;
}

export interface StandConfig {
  serial: SerialConfig;
  outputs: LogicalOutputConfig[];
  armPreset: AutoseqAction[];
  autosequenceTemplate: AutosequenceWindow[];
  policy: ControlPolicy;
  pressureCalibration: PressureCalibrationConfig;
  loadCellCalibration: LoadCellCalibrationConfig;
  thermocoupleCalibration: ThermocoupleCalibrationConfig;
}

export interface OutputRuntimeState {
  outputId: string;
  coilEnergized: boolean;
  physicalOpen: boolean | null;
}

export interface TelemetryPoint {
  timestampMs: number;
  forceN: number;
  forceRaw?: number;
  pressureBar: number;
  p2Bar?: number;
  p3Bar?: number;
  p4Bar?: number;
  p5Bar?: number;
  p6Bar?: number;
  p7Bar?: number;
  dp1Bar?: number;
  dp2Bar?: number;
  currentMa: number;
  tempC: number;
  p1V?: number;
  p2V?: number;
  p3V?: number;
  p4V?: number;
  p5V?: number;
  p6V?: number;
  p7V?: number;
  p8V?: number;
  p9V?: number;
  tc1C?: number;
  tc2C?: number;
  tc3C?: number;
  tc4C?: number;
  p1Cal?: number;
  p2Cal?: number;
  p3Cal?: number;
  p4Cal?: number;
  p5Cal?: number;
  p6Cal?: number;
  p7Cal?: number;
  p8Cal?: number;
  p9Cal?: number;
}

export type RecordedEventKind =
  | "OUTPUT_CMD"
  | "OUTPUT_STATE"
  | "MODE_CHANGE"
  | "ABORT"
  | "CLEAR_ABORT"
  | "AUTOSEQ_STEP"
  | "AUTOSEQ_STATE";

export interface RecordedEvent {
  tsMs: number;
  kind: RecordedEventKind;
  source: "CONTROL" | "ECU" | "AUTOSEQ";
  outputId?: string;
  channel?: number;
  coilEnergized?: boolean;
  physicalOpen?: boolean | null;
  mode?: StandMode;
  stepId?: string;
  stepName?: string;
  status?: string;
  message?: string;
}

export interface RecordingState {
  active: boolean;
  recordingId: string | null;
  startedAtMs: number | null;
  stoppedAtMs: number | null;
  samples: number;
  events: number;
  lastFilePath: string | null;
  lastError: string | null;
}

export interface ReplayBundleIndex {
  version: 1;
  recordingId: string;
  startedAtMs: number;
  stoppedAtMs: number;
  durationMs: number;
  sampleCount: number;
  eventCount: number;
  files: {
    telemetry: string;
    events: string;
    faults: string;
    meta: string;
  };
}

export interface ReplayData {
  index: ReplayBundleIndex;
  telemetry: TelemetryPoint[];
  events: RecordedEvent[];
  faults: FaultEvent[];
  outputs: LogicalOutputConfig[];
}

export interface ExportRecordingResult {
  ok: boolean;
  path: string;
  error: string | null;
}

export interface ImportReplayResult {
  ok: boolean;
  replayId: string;
  error: string | null;
}

export interface RecordingSummary {
  id: string;
  startedAtMs: number;
  stoppedAtMs: number | null;
  sampleCount: number;
  eventCount: number;
  path: string;
}

export type PortConnectionPhase = "DISCONNECTED" | "OPENING" | "VALIDATING" | "READY" | "ERROR";

export interface PortConnectionState {
  connected: boolean;
  phase: PortConnectionPhase;
  portPath: string;
  transportOpen: boolean;
  lastTelemetryAtMs: number | null;
  lastError: string | null;
}

export interface AutoseqRuntimeState {
  running: boolean;
  currentStepIndex: number;
  startedAtMs: number | null;
  message: string;
}

export interface FaultEvent {
  timestampMs: number;
  level: "INFO" | "WARN" | "ERROR";
  source: "ECU" | "CONTROL";
  message: string;
}

export interface StandSnapshot {
  mode: StandMode;
  abortActive: boolean;
  outputs: OutputRuntimeState[];
  telemetry: TelemetryPoint | null;
  telemetryHistory: TelemetryPoint[];
  recording: RecordingState;
  config: StandConfig;
  ports: PortConnectionState;
  autoseq: AutoseqRuntimeState;
  faults: FaultEvent[];
  updatedAtMs: number;
}

export interface SerialPortInfo {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  vendorId?: string;
  productId?: string;
}

export interface SessionInfo {
  sessionDir: string;
  startedAtIso: string;
}

export interface IpcGetSnapshotResponse {
  snapshot: StandSnapshot;
  session: SessionInfo;
}

export type ModeCommand = Extract<StandMode, "SAFE" | "MANUAL" | "ARM">;
