import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  PRESSURE_CALIBRATED_FIELDS,
  PRESSURE_VOLTAGE_FIELDS,
  THERMOCOUPLE_FIELDS
} from "@shared/logic";
import type {
  ExportRecordingResult,
  FaultEvent,
  ImportReplayResult,
  LogicalOutputConfig,
  RecordedEvent,
  RecordingSummary,
  RecordingState,
  ReplayBundleIndex,
  ReplayData,
  StandMode,
  TelemetryPoint
} from "@shared/types";

const MAX_REPLAY_BUNDLE_BYTES = 64 * 1024 * 1024;
const PRESSURE_BAR_FIELDS = ["p2Bar", "p3Bar", "p4Bar", "p5Bar", "p6Bar", "p7Bar", "dp1Bar", "dp2Bar"] as const;

const readFile = promisify(fs.readFile);
const writeFile = promisify(fs.writeFile);
const mkdir = promisify(fs.mkdir);
const readdir = promisify(fs.readdir);
const stat = promisify(fs.stat);

interface ActiveRecording {
  id: string;
  dir: string;
  startedAtMs: number;
  telemetryStream: fs.WriteStream;
  eventsStream: fs.WriteStream;
  faultsStream: fs.WriteStream;
  samples: number;
  events: number;
  faults: number;
  outputs: LogicalOutputConfig[];
}

interface RecordingMeta {
  recordingId: string;
  startedAtMs: number;
  stoppedAtMs: number | null;
  sampleCount: number;
  eventCount: number;
  faultCount: number;
  outputs: LogicalOutputConfig[];
}

interface TelemetryRow extends TelemetryPoint {
  mode: StandMode;
}

interface RecorderEvents {
  error: (message: string) => void;
}

function isoForPath(ts: number): string {
  return new Date(ts).toISOString().replace(/[:.]/g, "-");
}

function buildReplayId(): string {
  return `replay_${isoForPath(Date.now())}`;
}

function parseNdjsonLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function appendJsonLine(stream: fs.WriteStream, payload: unknown): void {
  stream.write(`${JSON.stringify(payload)}\n`);
}

function copyFiniteNumberField<T extends keyof TelemetryPoint>(
  target: TelemetryPoint,
  source: Partial<TelemetryPoint>,
  key: T
): void {
  const value = source[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    target[key] = value;
  }
}

function coerceTelemetryPoint(row: Partial<TelemetryPoint>): TelemetryPoint {
  const point: TelemetryPoint = {
    timestampMs: typeof row.timestampMs === "number" ? row.timestampMs : Date.now(),
    forceN: typeof row.forceN === "number" && Number.isFinite(row.forceN) ? row.forceN : Number.NaN,
    pressureBar:
      typeof row.pressureBar === "number" && Number.isFinite(row.pressureBar) ? row.pressureBar : Number.NaN,
    currentMa: typeof row.currentMa === "number" && Number.isFinite(row.currentMa) ? row.currentMa : Number.NaN,
    tempC: typeof row.tempC === "number" && Number.isFinite(row.tempC) ? row.tempC : Number.NaN
  };

  copyFiniteNumberField(point, row, "forceRaw");
  for (const field of PRESSURE_BAR_FIELDS) {
    copyFiniteNumberField(point, row, field);
  }
  for (const field of PRESSURE_VOLTAGE_FIELDS) {
    copyFiniteNumberField(point, row, field);
  }
  for (const field of THERMOCOUPLE_FIELDS) {
    copyFiniteNumberField(point, row, field);
  }
  for (const field of PRESSURE_CALIBRATED_FIELDS) {
    copyFiniteNumberField(point, row, field);
  }

  return point;
}

function closeStream(stream: fs.WriteStream): Promise<void> {
  if (stream.destroyed) return Promise.resolve();
  stream.end();
  return finished(stream);
}

export class RecorderService extends EventEmitter {
  private readonly recordingsDir: string;
  private active: ActiveRecording | null = null;
  private readonly replayStore = new Map<string, ReplayData>();
  private readonly recordingState: RecordingState = {
    active: false,
    recordingId: null,
    startedAtMs: null,
    stoppedAtMs: null,
    samples: 0,
    events: 0,
    lastFilePath: null,
    lastError: null
  };

  constructor(baseDir: string) {
    super();
    this.recordingsDir = path.join(baseDir, "recordings");
    fs.mkdirSync(this.recordingsDir, { recursive: true });
  }

  getState(): RecordingState {
    return { ...this.recordingState };
  }

  clearLastError(): void {
    this.recordingState.lastError = null;
  }

  private recordError(message: string): void {
    this.recordingState.lastError = message;
    this.emit("error", message);
  }

  private bindStreamError(stream: fs.WriteStream, label: string): void {
    stream.on("error", (err) => {
      this.recordError(`${label} recording stream error: ${err.message}`);
    });
  }

  private async writeMeta(meta: RecordingMeta, dir: string): Promise<void> {
    const target = path.join(dir, "meta.json");
    await writeFile(target, JSON.stringify(meta, null, 2), "utf8");
  }

  private async readMeta(dir: string): Promise<RecordingMeta | null> {
    const target = path.join(dir, "meta.json");
    if (!fs.existsSync(target)) return null;
    const raw = await readFile(target, "utf8");
    return JSON.parse(raw) as RecordingMeta;
  }

  async start(outputs: LogicalOutputConfig[]): Promise<void> {
    if (this.active) {
      throw new Error("Recording already active");
    }

    const now = Date.now();
    const id = isoForPath(now);
    const dir = path.join(this.recordingsDir, id);
    await mkdir(dir, { recursive: true });

    const telemetryStream = fs.createWriteStream(path.join(dir, "telemetry.ndjson"), { flags: "a" });
    const eventsStream = fs.createWriteStream(path.join(dir, "events.ndjson"), { flags: "a" });
    const faultsStream = fs.createWriteStream(path.join(dir, "faults.ndjson"), { flags: "a" });
    this.bindStreamError(telemetryStream, "telemetry");
    this.bindStreamError(eventsStream, "events");
    this.bindStreamError(faultsStream, "faults");

    this.active = {
      id,
      dir,
      startedAtMs: now,
      telemetryStream,
      eventsStream,
      faultsStream,
      samples: 0,
      events: 0,
      faults: 0,
      outputs: JSON.parse(JSON.stringify(outputs)) as LogicalOutputConfig[]
    };

    await this.writeMeta(
      {
        recordingId: id,
        startedAtMs: now,
        stoppedAtMs: null,
        sampleCount: 0,
        eventCount: 0,
        faultCount: 0,
        outputs: this.active.outputs
      },
      dir
    );

    this.recordingState.active = true;
    this.recordingState.recordingId = id;
    this.recordingState.startedAtMs = now;
    this.recordingState.stoppedAtMs = null;
    this.recordingState.samples = 0;
    this.recordingState.events = 0;
    this.recordingState.lastError = null;
  }

  appendTelemetry(point: TelemetryPoint, mode: StandMode): void {
    if (!this.active || this.recordingState.lastError) return;
    const row: TelemetryRow = { ...point, mode };
    try {
      appendJsonLine(this.active.telemetryStream, row);
      this.active.samples += 1;
      this.recordingState.samples = this.active.samples;
    } catch (err) {
      this.recordError(err instanceof Error ? err.message : String(err));
    }
  }

  appendEvent(event: RecordedEvent): void {
    if (!this.active || this.recordingState.lastError) return;
    try {
      appendJsonLine(this.active.eventsStream, event);
      this.active.events += 1;
      this.recordingState.events = this.active.events;
    } catch (err) {
      this.recordError(err instanceof Error ? err.message : String(err));
    }
  }

  appendFault(event: FaultEvent): void {
    if (!this.active || this.recordingState.lastError) return;
    try {
      appendJsonLine(this.active.faultsStream, event);
      this.active.faults += 1;
    } catch (err) {
      this.recordError(err instanceof Error ? err.message : String(err));
    }
  }

  async stop(): Promise<void> {
    if (!this.active) return;
    const active = this.active;
    this.active = null;

    await Promise.all([
      closeStream(active.telemetryStream),
      closeStream(active.eventsStream),
      closeStream(active.faultsStream)
    ]);

    const stoppedAtMs = Date.now();
    await this.writeMeta(
      {
        recordingId: active.id,
        startedAtMs: active.startedAtMs,
        stoppedAtMs,
        sampleCount: active.samples,
        eventCount: active.events,
        faultCount: active.faults,
        outputs: active.outputs
      },
      active.dir
    );

    this.recordingState.active = false;
    this.recordingState.recordingId = active.id;
    this.recordingState.startedAtMs = active.startedAtMs;
    this.recordingState.stoppedAtMs = stoppedAtMs;
    this.recordingState.samples = active.samples;
    this.recordingState.events = active.events;
  }

  private async resolveSummary(recordingId: string): Promise<RecordingSummary | null> {
    const dir = path.join(this.recordingsDir, recordingId);
    if (!fs.existsSync(dir)) return null;
    const meta = await this.readMeta(dir);
    if (!meta) return null;
    return {
      id: meta.recordingId,
      startedAtMs: meta.startedAtMs,
      stoppedAtMs: meta.stoppedAtMs,
      sampleCount: meta.sampleCount,
      eventCount: meta.eventCount,
      path: dir
    };
  }

  async listRecordings(): Promise<RecordingSummary[]> {
    if (!fs.existsSync(this.recordingsDir)) return [];
    const entries = await readdir(this.recordingsDir);
    const summaries: RecordingSummary[] = [];

    for (const entry of entries) {
      const fullPath = path.join(this.recordingsDir, entry);
      const st = await stat(fullPath);
      if (!st.isDirectory()) continue;
      const summary = await this.resolveSummary(entry);
      if (summary) summaries.push(summary);
    }

    summaries.sort((a, b) => b.startedAtMs - a.startedAtMs);
    return summaries;
  }

  private async buildBundleFromDir(dir: string): Promise<{
    index: ReplayBundleIndex;
    telemetryText: string;
    eventsText: string;
    faultsText: string;
    metaText: string;
  }> {
    const meta = await this.readMeta(dir);
    if (!meta) {
      throw new Error("Recording metadata missing");
    }
    if (!meta.stoppedAtMs) {
      throw new Error("Recording has not been stopped");
    }

    const telemetryPath = path.join(dir, "telemetry.ndjson");
    const eventsPath = path.join(dir, "events.ndjson");
    const faultsPath = path.join(dir, "faults.ndjson");
    const metaPath = path.join(dir, "meta.json");

    const [telemetryText, eventsText, faultsText, metaText] = await Promise.all([
      readFile(telemetryPath, "utf8"),
      readFile(eventsPath, "utf8"),
      readFile(faultsPath, "utf8"),
      readFile(metaPath, "utf8")
    ]);

    const index: ReplayBundleIndex = {
      version: 1,
      recordingId: meta.recordingId,
      startedAtMs: meta.startedAtMs,
      stoppedAtMs: meta.stoppedAtMs,
      durationMs: Math.max(0, meta.stoppedAtMs - meta.startedAtMs),
      sampleCount: meta.sampleCount,
      eventCount: meta.eventCount,
      files: {
        telemetry: "telemetry.ndjson",
        events: "events.ndjson",
        faults: "faults.ndjson",
        meta: "meta.json"
      }
    };

    return { index, telemetryText, eventsText, faultsText, metaText };
  }

  async exportRecording(recordingId: string, targetFilePath: string): Promise<ExportRecordingResult> {
    try {
      const summary = await this.resolveSummary(recordingId);
      if (!summary) {
        throw new Error(`Recording '${recordingId}' not found`);
      }

      const bundle = await this.buildBundleFromDir(summary.path);
      const outPath = targetFilePath.endsWith(".isrec") ? targetFilePath : `${targetFilePath}.isrec`;

      const archive = zipSync({
        "index.json": strToU8(JSON.stringify(bundle.index, null, 2)),
        [bundle.index.files.telemetry]: strToU8(bundle.telemetryText),
        [bundle.index.files.events]: strToU8(bundle.eventsText),
        [bundle.index.files.faults]: strToU8(bundle.faultsText),
        [bundle.index.files.meta]: strToU8(bundle.metaText)
      });

      await writeFile(outPath, Buffer.from(archive));
      this.recordingState.lastFilePath = outPath;
      this.recordingState.lastError = null;
      return { ok: true, path: outPath, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordingState.lastError = message;
      return { ok: false, path: "", error: message };
    }
  }

  async importReplay(filePath: string): Promise<ImportReplayResult> {
    try {
      const raw = await readFile(filePath);
      if (raw.byteLength > MAX_REPLAY_BUNDLE_BYTES) {
        throw new Error(`Replay bundle exceeds ${MAX_REPLAY_BUNDLE_BYTES} bytes`);
      }
      const archive = unzipSync(new Uint8Array(raw));

      const indexRaw = archive["index.json"];
      if (!indexRaw) throw new Error("Missing index.json in bundle");
      const index = JSON.parse(strFromU8(indexRaw)) as ReplayBundleIndex;

      const telemetryRaw = archive[index.files.telemetry];
      const eventsRaw = archive[index.files.events];
      const metaRaw = archive[index.files.meta];
      if (!telemetryRaw || !eventsRaw) {
        throw new Error("Missing telemetry/events stream in bundle");
      }
      const faultsRaw = archive[index.files.faults];

      const telemetry: TelemetryPoint[] = parseNdjsonLines(strFromU8(telemetryRaw)).map((line) => {
        const row = JSON.parse(line) as TelemetryRow;
        return coerceTelemetryPoint(row);
      });

      const events: RecordedEvent[] = parseNdjsonLines(strFromU8(eventsRaw)).map((line) => {
        return JSON.parse(line) as RecordedEvent;
      });
      const faults: FaultEvent[] = faultsRaw
        ? parseNdjsonLines(strFromU8(faultsRaw)).map((line) => JSON.parse(line) as FaultEvent)
        : [];
      const meta = metaRaw ? (JSON.parse(strFromU8(metaRaw)) as RecordingMeta) : null;
      const outputs = meta?.outputs
        ? (JSON.parse(JSON.stringify(meta.outputs)) as LogicalOutputConfig[])
        : [];

      const replayId = buildReplayId();
      this.replayStore.clear();
      this.replayStore.set(replayId, { index, telemetry, events, faults, outputs });
      return { ok: true, replayId, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, replayId: "", error: message };
    }
  }

  getReplayData(replayId: string): ReplayData {
    const data = this.replayStore.get(replayId);
    if (!data) throw new Error(`Unknown replay id '${replayId}'`);
    return {
      index: data.index,
      telemetry: [...data.telemetry],
      events: [...data.events],
      faults: [...data.faults],
      outputs: [...data.outputs]
    };
  }

  on<K extends keyof RecorderEvents>(eventName: K, listener: RecorderEvents[K]): this {
    return super.on(eventName, listener);
  }
}
