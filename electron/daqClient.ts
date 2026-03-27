import { EventEmitter } from "node:events";
import type { TelemetryPoint } from "@shared/types";
import { LineSerialPort } from "./lineSerialPort";

interface DaqClientEvents {
  connected: () => void;
  disconnected: () => void;
  error: (message: string) => void;
  telemetry: (point: TelemetryPoint) => void;
  rawLine: (line: string) => void;
}

function parseNumericField(line: string, field: string): number | null {
  const regex = new RegExp(`${field}=(-?\\d+(?:\\.\\d+)?)`);
  const match = line.match(regex);
  const raw = match?.[1];
  if (!raw) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
}

function parseKeyValueLine(line: string): TelemetryPoint | null {
  const forceN = parseNumericField(line, "force_N");
  const pressureBar = parseNumericField(line, "pressure_bar");
  const currentMa = parseNumericField(line, "current_mA");
  const tempC = parseNumericField(line, "temp_C");

  if (forceN === null || pressureBar === null || currentMa === null || tempC === null) {
    return null;
  }

  const tsRaw = parseNumericField(line, "ts");
  return {
    timestampMs: tsRaw === null ? Date.now() : Math.round(tsRaw),
    forceN,
    pressureBar,
    currentMa,
    tempC
  };
}

function parseLegacyLine(line: string): TelemetryPoint | null {
  const legacy = line.match(
    /^\s*(-?\d+(?:\.\d+)?)\s*N,\s*(-?\d+(?:\.\d+)?)\s*bar,\s*(-?\d+(?:\.\d+)?)\s*mA,\s*(-?\d+(?:\.\d+)?)\s*C\s*$/i
  );
  if (!legacy) return null;
  const forceN = Number.parseFloat(legacy[1] ?? "");
  const pressureBar = Number.parseFloat(legacy[2] ?? "");
  const currentMa = Number.parseFloat(legacy[3] ?? "");
  const tempC = Number.parseFloat(legacy[4] ?? "");

  if (![forceN, pressureBar, currentMa, tempC].every((value) => Number.isFinite(value))) {
    return null;
  }

  return {
    timestampMs: Date.now(),
    forceN,
    pressureBar,
    currentMa,
    tempC
  };
}

export class DaqClient extends EventEmitter {
  private readonly serial = new LineSerialPort();

  constructor() {
    super();

    this.serial.on("open", () => this.emit("connected"));
    this.serial.on("close", () => this.emit("disconnected"));
    this.serial.on("error", (message) => this.emit("error", message));
    this.serial.on("line", (line) => {
      const trimmed = line.trim();
      this.emit("rawLine", trimmed);
      const parsed = parseKeyValueLine(trimmed) ?? parseLegacyLine(trimmed);
      if (parsed) this.emit("telemetry", parsed);
    });
  }

  get connected(): boolean {
    return this.serial.isOpen;
  }

  async connect(path: string, baudRate: number): Promise<void> {
    await this.serial.connect(path, baudRate);
  }

  async disconnect(): Promise<void> {
    await this.serial.disconnect();
  }

  on<K extends keyof DaqClientEvents>(eventName: K, listener: DaqClientEvents[K]): this {
    return super.on(eventName, listener);
  }
}
