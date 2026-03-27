import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import {
  PRESSURE_CALIBRATED_FIELDS,
  PRESSURE_VOLTAGE_FIELDS,
  THERMOCOUPLE_FIELDS
} from "@shared/logic";
import type { FaultEvent, SessionInfo, TelemetryPoint } from "@shared/types";

function isoForPath(ts: number): string {
  return new Date(ts).toISOString().replace(/[:.]/g, "-");
}

function formatCsvValue(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return `${value}`;
}

const PRESSURE_BAR_FIELDS = ["p2Bar", "p3Bar", "p4Bar", "p5Bar", "p6Bar", "p7Bar", "dp1Bar", "dp2Bar"] as const;

interface CsvLoggerEvents {
  error: (message: string) => void;
}

function closeStream(stream: fs.WriteStream): Promise<void> {
  if (stream.destroyed) return Promise.resolve();
  stream.end();
  return finished(stream);
}

export class CsvLogger extends EventEmitter {
  private readonly telemetryStream: fs.WriteStream;
  private readonly eventsStream: fs.WriteStream;
  private readonly autoseqStream: fs.WriteStream;
  private lastError: string | null = null;
  private closed = false;
  readonly session: SessionInfo;

  constructor(baseDir: string) {
    super();
    const now = Date.now();
    const sessionDir = path.join(baseDir, "sessions", isoForPath(now));
    fs.mkdirSync(sessionDir, { recursive: true });

    this.session = {
      sessionDir,
      startedAtIso: new Date(now).toISOString()
    };

    this.telemetryStream = fs.createWriteStream(path.join(sessionDir, "telemetry.csv"), { flags: "a" });
    this.eventsStream = fs.createWriteStream(path.join(sessionDir, "events.csv"), { flags: "a" });
    this.autoseqStream = fs.createWriteStream(path.join(sessionDir, "autoseq.csv"), { flags: "a" });

    const pressureVoltHeaders = PRESSURE_VOLTAGE_FIELDS.map((field) => field.replace("V", "_v"));
    const pressureBarHeaders = PRESSURE_BAR_FIELDS.map((field) => field.replace("Bar", "_bar"));
    const thermocoupleHeaders = THERMOCOUPLE_FIELDS.map((field) => field.replace("C", "_C"));
    const calibratedHeaders = PRESSURE_CALIBRATED_FIELDS.map((field) => field.replace("Cal", "_cal"));
    this.telemetryStream.write(
      `ts_ms,force_N,pressure_bar,${pressureBarHeaders.join(",")},current_mA,temp_C,${pressureVoltHeaders.join(",")},${thermocoupleHeaders.join(",")},${calibratedHeaders.join(",")},mode\n`
    );
    this.eventsStream.write("ts_ms,level,source,message\n");
    this.autoseqStream.write("ts_ms,step_id,step_name,status\n");

    this.bindStreamError(this.telemetryStream, "telemetry");
    this.bindStreamError(this.eventsStream, "events");
    this.bindStreamError(this.autoseqStream, "autoseq");
  }

  private bindStreamError(stream: fs.WriteStream, label: string): void {
    stream.on("error", (err) => {
      const message = `${label} log stream error: ${err.message}`;
      if (this.lastError === message) return;
      this.lastError = message;
      this.emit("error", message);
    });
  }

  private writeLine(stream: fs.WriteStream, line: string): void {
    if (this.closed || this.lastError) return;
    try {
      stream.write(line);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.lastError === message) return;
      this.lastError = message;
      this.emit("error", message);
    }
  }

  logTelemetry(point: TelemetryPoint, mode: string): void {
    const pressureVoltValues = PRESSURE_VOLTAGE_FIELDS.map((field) => formatCsvValue(point[field]));
    const pressureBarValues = PRESSURE_BAR_FIELDS.map((field) => formatCsvValue(point[field]));
    const thermocoupleValues = THERMOCOUPLE_FIELDS.map((field) => formatCsvValue(point[field]));
    const calibratedValues = PRESSURE_CALIBRATED_FIELDS.map((field) => formatCsvValue(point[field]));
    this.writeLine(
      this.telemetryStream,
      `${point.timestampMs},${point.forceN},${point.pressureBar},${pressureBarValues.join(",")},${point.currentMa},${point.tempC},${pressureVoltValues.join(",")},${thermocoupleValues.join(",")},${calibratedValues.join(",")},${mode}\n`
    );
  }

  logEvent(event: FaultEvent): void {
    const sanitized = event.message.replace(/,/g, " ");
    this.writeLine(this.eventsStream, `${event.timestampMs},${event.level},${event.source},${sanitized}\n`);
  }

  logAutoseq(stepId: string, stepName: string, status: string): void {
    const ts = Date.now();
    const cleanName = stepName.replace(/,/g, " ");
    const cleanStatus = status.replace(/,/g, " ");
    this.writeLine(this.autoseqStream, `${ts},${stepId},${cleanName},${cleanStatus}\n`);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Promise.all([
      closeStream(this.telemetryStream),
      closeStream(this.eventsStream),
      closeStream(this.autoseqStream)
    ]);
  }

  on<K extends keyof CsvLoggerEvents>(eventName: K, listener: CsvLoggerEvents[K]): this {
    return super.on(eventName, listener);
  }
}
