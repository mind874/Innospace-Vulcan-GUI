import { EventEmitter } from "node:events";
import type { TelemetryPoint } from "@shared/types";
import { LineSerialPort } from "./lineSerialPort";

export interface UnifiedTelemetryFrame {
  timestampMs: number;
  p1: number;
  p2: number;
  p3: number;
  p4: number;
  p5: number;
  p6: number;
  p7: number;
  dp1: number;
  dp2: number;
  t1: number;
  t2: number;
  t3: number;
  t4: number;
  l1: number;
  p1V: number;
  p2V: number;
  p3V: number;
  p4V: number;
  p5V: number;
  p6V: number;
  p7V: number;
  p8V: number;
  p9V: number;
  tc1C: number;
  tc2C: number;
  tc3C: number;
  tc4C: number;
  manualMode: boolean;
  abort: boolean;
  armed: boolean;
  seqState: number;
  point: TelemetryPoint;
}

export interface EcuAckFrame {
  type: "OK" | "ERR";
  cmd?: string;
  code?: string;
  msg?: string;
}

type EcuProtocol = "UNKNOWN" | "JSON" | "LEGACY_TEXT";
const LEGACY_ACK_TIMEOUT_MS = 500;

interface LegacyModeState {
  manualMode: boolean;
  abort: boolean;
  armed: boolean;
  seqState: number;
}

interface PendingLegacyAck {
  resolve: (ack: EcuAckFrame) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface EcuClientEvents {
  transportOpen: () => void;
  transportClosed: () => void;
  connected: () => void;
  disconnected: () => void;
  error: (message: string) => void;
  telemetry: (frame: UnifiedTelemetryFrame) => void;
  rawLine: (line: string) => void;
  ack: (frame: EcuAckFrame) => void;
}

type JsonObject = Record<string, unknown>;

function getOptionalNumber(obj: JsonObject, key: string): number | null {
  const value = obj[key];
  if (typeof value === "undefined" || value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function getOptionalString(obj: JsonObject, key: string): string | null {
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function getNumberOr(obj: JsonObject, key: string, fallback = 0): number {
  const value = getOptionalNumber(obj, key);
  return value === null ? fallback : value;
}

function getInt(obj: JsonObject, key: string): number {
  return Math.round(getNumberOr(obj, key, 0));
}

function isTelemetryPacket(obj: JsonObject): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, "p1") ||
    Object.prototype.hasOwnProperty.call(obj, "p1_v") ||
    Object.prototype.hasOwnProperty.call(obj, "l1") ||
    Object.prototype.hasOwnProperty.call(obj, "manual_mode") ||
    Object.prototype.hasOwnProperty.call(obj, "armed")
  );
}

function isAckPacket(obj: JsonObject): boolean {
  return obj.type === "OK" || obj.type === "ERR";
}

function extractJsonCandidate(line: string): string | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;

  const firstBrace = trimmed.indexOf("{");
  if (firstBrace < 0) return null;
  const lastBrace = trimmed.lastIndexOf("}");
  if (lastBrace <= firstBrace) return null;
  return trimmed.slice(firstBrace, lastBrace + 1);
}

function parseAck(obj: JsonObject): EcuAckFrame {
  const cmd = getOptionalString(obj, "cmd");
  const code = getOptionalString(obj, "code");
  const msg = getOptionalString(obj, "msg");
  return {
    type: obj.type === "ERR" ? "ERR" : "OK",
    ...(cmd ? { cmd } : {}),
    ...(code ? { code } : {}),
    ...(msg ? { msg } : {})
  };
}

function pressureFromVolt(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.max(0, (v / 3.3) * 25);
}

function parseLegacyCsvTelemetry(line: string, modeState: LegacyModeState): UnifiedTelemetryFrame | null {
  const fields = line.split(",");
  if (fields.length !== 15) return null;

  const values = fields.map((field) => Number.parseFloat(field.trim()));
  if (values.some((value) => !Number.isFinite(value))) return null;

  const [, l1, p1V, p2V, p3V, p4V, p5V, p6V, p7V, p8V, p9V, tc1C, tc2C, tc3C, tc4C] = values;

  return parseTelemetry({
    p1: pressureFromVolt(p1V ?? 0),
    p2: pressureFromVolt(p2V ?? 0),
    p3: pressureFromVolt(p3V ?? 0),
    p4: pressureFromVolt(p4V ?? 0),
    p5: pressureFromVolt(p5V ?? 0),
    p6: pressureFromVolt(p6V ?? 0),
    p7: pressureFromVolt(p7V ?? 0),
    dp1: pressureFromVolt(p3V ?? 0),
    dp2: pressureFromVolt(p4V ?? 0),
    t1: tc1C ?? 0,
    t2: tc2C ?? 0,
    t3: tc3C ?? 0,
    t4: tc4C ?? 0,
    l1: l1 ?? 0,
    p1_v: p1V ?? 0,
    p2_v: p2V ?? 0,
    p3_v: p3V ?? 0,
    p4_v: p4V ?? 0,
    p5_v: p5V ?? 0,
    p6_v: p6V ?? 0,
    p7_v: p7V ?? 0,
    p8_v: p8V ?? 0,
    p9_v: p9V ?? 0,
    tc1_C: tc1C ?? 0,
    tc2_C: tc2C ?? 0,
    tc3_C: tc3C ?? 0,
    tc4_C: tc4C ?? 0,
    manual_mode: modeState.manualMode ? 1 : 0,
    abort: modeState.abort ? 1 : 0,
    armed: modeState.armed ? 1 : 0,
    seq_state: modeState.seqState
  });
}

function parseLegacyAckLine(line: string): EcuAckFrame | null {
  if (line.startsWith("[OK]")) {
    return {
      type: "OK",
      cmd: "LEGACY",
      msg: line.slice(4).trim()
    };
  }

  if (line.startsWith("[ERR]")) {
    return {
      type: "ERR",
      code: "LEGACY",
      msg: line.slice(5).trim()
    };
  }

  if (line.startsWith("[STATUS]")) {
    return {
      type: "OK",
      cmd: "STATUS",
      msg: line.slice(8).trim()
    };
  }

  return null;
}

function parseTelemetry(obj: JsonObject): UnifiedTelemetryFrame {
  const timestampMs = Date.now();

  const p1 = getOptionalNumber(obj, "p1");
  const p2 = getOptionalNumber(obj, "p2");
  const p3 = getOptionalNumber(obj, "p3");
  const p4 = getOptionalNumber(obj, "p4");
  const p5 = getOptionalNumber(obj, "p5");
  const p6 = getOptionalNumber(obj, "p6");
  const p7 = getOptionalNumber(obj, "p7");

  const dp1 = getOptionalNumber(obj, "dp1");
  const dp2 = getOptionalNumber(obj, "dp2");

  const t1 = getOptionalNumber(obj, "t1");
  const t2 = getOptionalNumber(obj, "t2");
  const t3 = getOptionalNumber(obj, "t3");
  const t4 = getOptionalNumber(obj, "t4");

  const l1 = getOptionalNumber(obj, "l1");

  const p1V = getOptionalNumber(obj, "p1_v");
  const p2V = getOptionalNumber(obj, "p2_v");
  const p3V = getOptionalNumber(obj, "p3_v");
  const p4V = getOptionalNumber(obj, "p4_v");
  const p5V = getOptionalNumber(obj, "p5_v");
  const p6V = getOptionalNumber(obj, "p6_v");
  const p7V = getOptionalNumber(obj, "p7_v");
  const p8V = getOptionalNumber(obj, "p8_v");
  const p9V = getOptionalNumber(obj, "p9_v");

  const tc1C = getOptionalNumber(obj, "tc1_C");
  const tc2C = getOptionalNumber(obj, "tc2_C");
  const tc3C = getOptionalNumber(obj, "tc3_C");
  const tc4C = getOptionalNumber(obj, "tc4_C");
  const tc1Resolved = tc1C ?? t1;
  const tc2Resolved = tc2C ?? t2;
  const tc3Resolved = tc3C ?? t3;
  const tc4Resolved = tc4C ?? t4;

  const manualMode = getInt(obj, "manual_mode") === 1;
  const abort = getInt(obj, "abort") === 1;
  const armed = getInt(obj, "armed") === 1;
  const seqState = getInt(obj, "seq_state");

  const tempPrimary = tc1Resolved;

  const point: TelemetryPoint = {
    timestampMs,
    forceRaw: l1 ?? Number.NaN,
    forceN: l1 ?? Number.NaN,
    pressureBar: p1 ?? Number.NaN,
    currentMa: Number.NaN,
    tempC: tempPrimary ?? Number.NaN
  };

  if (p2 !== null) point.p2Bar = p2;
  if (p3 !== null) point.p3Bar = p3;
  if (p4 !== null) point.p4Bar = p4;
  if (p5 !== null) point.p5Bar = p5;
  if (p6 !== null) point.p6Bar = p6;
  if (p7 !== null) point.p7Bar = p7;
  if (dp1 !== null) point.dp1Bar = dp1;
  if (dp2 !== null) point.dp2Bar = dp2;
  if (p1V !== null) point.p1V = p1V;
  if (p2V !== null) point.p2V = p2V;
  if (p3V !== null) point.p3V = p3V;
  if (p4V !== null) point.p4V = p4V;
  if (p5V !== null) point.p5V = p5V;
  if (p6V !== null) point.p6V = p6V;
  if (p7V !== null) point.p7V = p7V;
  if (p8V !== null) point.p8V = p8V;
  if (p9V !== null) point.p9V = p9V;
  if (tc1Resolved !== null) point.tc1C = tc1Resolved;
  if (tc2Resolved !== null) point.tc2C = tc2Resolved;
  if (tc3Resolved !== null) point.tc3C = tc3Resolved;
  if (tc4Resolved !== null) point.tc4C = tc4Resolved;

  return {
    timestampMs,
    p1: p1 ?? Number.NaN,
    p2: p2 ?? Number.NaN,
    p3: p3 ?? Number.NaN,
    p4: p4 ?? Number.NaN,
    p5: p5 ?? Number.NaN,
    p6: p6 ?? Number.NaN,
    p7: p7 ?? Number.NaN,
    dp1: dp1 ?? Number.NaN,
    dp2: dp2 ?? Number.NaN,
    t1: t1 ?? Number.NaN,
    t2: t2 ?? Number.NaN,
    t3: t3 ?? Number.NaN,
    t4: t4 ?? Number.NaN,
    l1: l1 ?? Number.NaN,
    p1V: p1V ?? Number.NaN,
    p2V: p2V ?? Number.NaN,
    p3V: p3V ?? Number.NaN,
    p4V: p4V ?? Number.NaN,
    p5V: p5V ?? Number.NaN,
    p6V: p6V ?? Number.NaN,
    p7V: p7V ?? Number.NaN,
    p8V: p8V ?? Number.NaN,
    p9V: p9V ?? Number.NaN,
    tc1C: tc1Resolved ?? Number.NaN,
    tc2C: tc2Resolved ?? Number.NaN,
    tc3C: tc3Resolved ?? Number.NaN,
    tc4C: tc4Resolved ?? Number.NaN,
    manualMode,
    abort,
    armed,
    seqState,
    point
  };
}

export class EcuClient extends EventEmitter {
  private readonly serial: LineSerialPort;
  private validated = false;
  private validationPromise: Promise<void> | null = null;
  private lastTelemetryMs: number | null = null;
  private protocol: EcuProtocol = "UNKNOWN";
  private readonly legacyModeState: LegacyModeState = {
    manualMode: false,
    abort: false,
    armed: false,
    seqState: 0
  };
  private pendingLegacyAck: PendingLegacyAck | null = null;

  constructor(serial: LineSerialPort = new LineSerialPort()) {
    super();
    this.serial = serial;

    this.serial.on("open", () => this.emit("transportOpen"));
    this.serial.on("close", () => {
      const wasReady = this.validated;
      this.rejectPendingLegacyAck(new Error("Serial port closed during legacy ECU command"));
      this.validated = false;
      this.validationPromise = null;
      this.protocol = "UNKNOWN";
      this.resetLegacyModeState();
      this.emit("transportClosed");
      if (wasReady) {
        this.emit("disconnected");
      }
    });
    this.serial.on("error", (message) => {
      this.rejectPendingLegacyAck(new Error(message));
      this.emit("error", message);
    });
    this.serial.on("line", (line) => this.handleLine(line));
  }

  get connected(): boolean {
    return this.serial.isOpen;
  }

  get ready(): boolean {
    return this.validated;
  }

  get lastTelemetryAtMs(): number | null {
    return this.lastTelemetryMs;
  }

  private markValidated(): void {
    if (this.validated) return;
    this.validated = true;
    this.emit("connected");
  }

  async connect(
    path: string,
    baudRate: number,
    options: { validationTimeoutMs?: number } = {}
  ): Promise<void> {
    this.validated = false;
    this.lastTelemetryMs = null;
    this.protocol = "UNKNOWN";
    this.resetLegacyModeState();
    await this.serial.connect(path, baudRate);
    try {
      await this.validateSession(options.validationTimeoutMs ?? 3_000);
    } catch (err) {
      await this.disconnect();
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.rejectPendingLegacyAck(new Error("Legacy ECU command cancelled"));
    this.validated = false;
    this.validationPromise = null;
    this.protocol = "UNKNOWN";
    this.resetLegacyModeState();
    await this.serial.disconnect();
  }

  private resetLegacyModeState(): void {
    this.legacyModeState.manualMode = false;
    this.legacyModeState.abort = false;
    this.legacyModeState.armed = false;
    this.legacyModeState.seqState = 0;
  }

  private resolvePendingLegacyAck(ack: EcuAckFrame): void {
    const pending = this.pendingLegacyAck;
    if (!pending) return;
    this.pendingLegacyAck = null;
    clearTimeout(pending.timer);
    if (ack.type === "ERR") {
      pending.reject(new Error(ack.msg?.trim() || "Legacy ECU command failed"));
      return;
    }
    pending.resolve(ack);
  }

  private rejectPendingLegacyAck(error: Error): void {
    const pending = this.pendingLegacyAck;
    if (!pending) return;
    this.pendingLegacyAck = null;
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  private async validateSession(timeoutMs: number): Promise<void> {
    if (this.validated) return;
    if (this.validationPromise) return this.validationPromise;

    this.validationPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      let pingTimer: NodeJS.Timeout | null = null;
      const timeoutId = setTimeout(() => {
        fail(new Error(`ECU validation timed out after ${timeoutMs} ms`));
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timeoutId);
        if (pingTimer) clearInterval(pingTimer);
        this.removeListener("connected", handleConnected);
        this.removeListener("transportClosed", handleClosed);
        this.removeListener("error", handleError);
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const handleConnected = () => finish();
      const handleClosed = () => fail(new Error("Serial port closed during ECU validation"));
      const handleError = (message: string) => fail(new Error(message));

      this.on("connected", handleConnected);
      this.on("transportClosed", handleClosed);
      this.on("error", handleError);

      const tryPing = () => {
        void this.ping().catch(() => {
          // Some boards need a brief boot window after the serial port opens.
          // Keep retrying until the transport fails or validation times out.
        });
      };

      tryPing();
      pingTimer = setInterval(tryPing, 250);
    });

    try {
      await this.validationPromise;
    } finally {
      this.validationPromise = null;
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    this.emit("rawLine", trimmed);

    const legacyTelemetry = parseLegacyCsvTelemetry(trimmed, this.legacyModeState);
    if (legacyTelemetry) {
      this.protocol = "LEGACY_TEXT";
      this.lastTelemetryMs = legacyTelemetry.timestampMs;
      this.emit("telemetry", legacyTelemetry);
      this.markValidated();
      return;
    }

    const legacyAck = parseLegacyAckLine(trimmed);
    if (legacyAck) {
      this.protocol = "LEGACY_TEXT";
      this.emit("ack", legacyAck);
      this.resolvePendingLegacyAck(legacyAck);
      if ((legacyAck.cmd ?? "").toUpperCase() === "STATUS") {
        this.markValidated();
      }
      return;
    }

    const jsonCandidate = extractJsonCandidate(trimmed);
    if (!jsonCandidate) return;

    try {
      const parsed = JSON.parse(jsonCandidate) as JsonObject;
      if (isTelemetryPacket(parsed)) {
        this.protocol = "JSON";
        const frame = parseTelemetry(parsed);
        this.lastTelemetryMs = frame.timestampMs;
        this.emit("telemetry", frame);
        this.markValidated();
        return;
      }
      if (isAckPacket(parsed)) {
        this.protocol = "JSON";
        const ack = parseAck(parsed);
        this.emit("ack", ack);
        if (ack.type === "OK" && (ack.cmd ?? "").toUpperCase() === "PING") {
          this.markValidated();
        }
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }

  private async sendJsonCommand(payload: JsonObject): Promise<void> {
    if (!this.connected) throw new Error("ECU not connected");
    await this.serial.writeLine(JSON.stringify(payload));
  }

  private async sendLegacyCommand(command: string): Promise<void> {
    if (!this.connected) throw new Error("ECU not connected");
    if (this.pendingLegacyAck) {
      throw new Error("Another legacy ECU command is already pending");
    }

    const ackPromise = new Promise<EcuAckFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingLegacyAck?.timer !== timer) return;
        this.pendingLegacyAck = null;
        reject(new Error(`Legacy ECU command timed out: ${command}`));
      }, LEGACY_ACK_TIMEOUT_MS);

      this.pendingLegacyAck = { resolve, reject, timer };
    });

    try {
      await this.serial.writeLine(command);
      await ackPromise;
    } catch (err) {
      this.rejectPendingLegacyAck(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }
  }

  async ping(): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      await this.sendLegacyCommand("status");
      return;
    }
    await this.sendJsonCommand({ cmd: "PING" });
  }

  async setRelay(channel: number, energized: boolean): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      await this.sendLegacyCommand(`r${channel} ${energized ? "on" : "off"}`);
      return;
    }
    await this.sendJsonCommand({ cmd: "SET_RELAY", ch: channel, val: energized ? 1 : 0 });
  }

  async arm(): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      if (!this.connected) throw new Error("ECU not connected");
      this.legacyModeState.manualMode = false;
      this.legacyModeState.abort = false;
      this.legacyModeState.armed = true;
      this.legacyModeState.seqState = 1;
      return;
    }
    await this.sendJsonCommand({ cmd: "ARM" });
  }

  async disarm(): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      await this.sendLegacyCommand("all off");
      this.legacyModeState.manualMode = false;
      this.legacyModeState.armed = false;
      this.legacyModeState.seqState = 0;
      return;
    }
    await this.sendJsonCommand({ cmd: "DISARM" });
  }

  async abort(): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      await this.sendLegacyCommand("all off");
      this.legacyModeState.manualMode = false;
      this.legacyModeState.abort = true;
      this.legacyModeState.armed = false;
      this.legacyModeState.seqState = 0;
      return;
    }
    await this.sendJsonCommand({ cmd: "ABORT" });
  }

  async clearAbort(): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      if (!this.connected) throw new Error("ECU not connected");
      this.legacyModeState.abort = false;
      return;
    }
    await this.sendJsonCommand({ cmd: "CLEAR_ABORT" });
  }

  async seqStart(): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      if (!this.connected) throw new Error("ECU not connected");
      this.legacyModeState.manualMode = false;
      this.legacyModeState.abort = false;
      this.legacyModeState.armed = true;
      this.legacyModeState.seqState = 2;
      return;
    }
    await this.sendJsonCommand({ cmd: "SEQ_START" });
  }

  async seqStop(): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      if (!this.connected) throw new Error("ECU not connected");
      this.legacyModeState.seqState = this.legacyModeState.armed ? 1 : 0;
      return;
    }
    await this.sendJsonCommand({ cmd: "SEQ_STOP" });
  }

  async setManualMode(enabled: boolean): Promise<void> {
    if (this.protocol === "LEGACY_TEXT") {
      if (!this.connected) throw new Error("ECU not connected");
      if (enabled) {
        this.legacyModeState.manualMode = true;
        this.legacyModeState.armed = false;
        this.legacyModeState.seqState = 0;
      } else {
        this.legacyModeState.manualMode = false;
        if (!this.legacyModeState.armed) this.legacyModeState.seqState = 0;
      }
      return;
    }
    await this.sendJsonCommand({ cmd: "SET_MANUAL", val: enabled ? 1 : 0 });
  }

  on<K extends keyof EcuClientEvents>(eventName: K, listener: EcuClientEvents[K]): this {
    return super.on(eventName, listener);
  }
}
