import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defaultConfig } from "../shared/defaults";
import type { StandConfig } from "../shared/types";
import { ConfigStore } from "../electron/configStore";
import { ControlEngine } from "../electron/controlEngine";
import { CsvLogger } from "../electron/csvLogger";
import { EcuClient } from "../electron/ecuClient";
import { RecorderService } from "../electron/recorder";
import type { LineSerialPort } from "../electron/lineSerialPort";

type JsonPacket = Record<string, unknown>;

function isJsonPacket(payload: JsonPacket | string): payload is JsonPacket {
  return typeof payload !== "string";
}

interface FakeSerialOptions {
  onConnect?: (port: FakeLineSerialPort) => void | Promise<void>;
  onWrite?: (payload: JsonPacket | string, port: FakeLineSerialPort) => void | Promise<void>;
}

export class FakeLineSerialPort extends EventEmitter {
  isOpen = false;
  path = "";
  baudRate = 0;
  readonly writes: JsonPacket[] = [];
  readonly rawWrites: string[] = [];
  private readonly options: FakeSerialOptions;

  constructor(options: FakeSerialOptions = {}) {
    super();
    this.options = options;
  }

  async connect(pathName: string, baudRate: number): Promise<void> {
    this.path = pathName;
    this.baudRate = baudRate;
    this.isOpen = true;
    this.emit("open");
    await this.options.onConnect?.(this);
  }

  async disconnect(): Promise<void> {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.emit("close");
  }

  async writeLine(line: string): Promise<void> {
    if (!this.isOpen) {
      throw new Error("Serial port is not open");
    }
    this.rawWrites.push(line);

    let payload: JsonPacket | string = line;
    try {
      payload = JSON.parse(line) as JsonPacket;
      this.writes.push(payload);
    } catch {
      // Legacy text protocol line.
    }

    await this.options.onWrite?.(payload, this);
  }

  emitLine(line: string): void {
    this.emit("line", line);
  }

  emitAck(cmd = "PING"): void {
    this.emitLine(JSON.stringify({ type: "OK", cmd }));
  }

  emitLegacyAck(message = "OK"): void {
    this.emitLine(`[OK] ${message}`);
  }

  emitLegacyError(message = "legacy command failed"): void {
    this.emitLine(`[ERR] ${message}`);
  }

  emitTelemetry(patch: JsonPacket = {}): void {
    this.emitLine(
      JSON.stringify({
        p1: 1,
        p2: 2,
        p3: 3,
        p4: 4,
        p5: 5,
        p6: 6,
        p7: 7,
        dp1: 0.5,
        dp2: 0.25,
        l1: 12,
        p1_v: 0.1,
        p2_v: 0.2,
        p3_v: 0.3,
        p4_v: 0.4,
        p5_v: 0.5,
        p6_v: 0.6,
        p7_v: 0.7,
        p8_v: 0.8,
        p9_v: 0.9,
        tc1_C: 100,
        tc2_C: 101,
        tc3_C: 102,
        tc4_C: 103,
        manual_mode: 0,
        abort: 0,
        armed: 0,
        seq_state: 0,
        ...patch
      })
    );
  }

  emitLegacyCsvTelemetry(
    values: Partial<{
      tMs: number;
      forceN: number;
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
    }> = {}
  ): void {
    const row = [
      values.tMs ?? 1000,
      values.forceN ?? 10,
      values.p1V ?? 0.1,
      values.p2V ?? 0.2,
      values.p3V ?? 0.3,
      values.p4V ?? 0.4,
      values.p5V ?? 0.5,
      values.p6V ?? 0.6,
      values.p7V ?? 0.7,
      values.p8V ?? 0.8,
      values.p9V ?? 0.9,
      values.tc1C ?? 20,
      values.tc2C ?? 21,
      values.tc3C ?? 22,
      values.tc4C ?? 23
    ];
    this.emitLine(row.join(","));
  }
}

export function createValidatedEcu(fakePort: FakeLineSerialPort): EcuClient {
  return new EcuClient(fakePort as unknown as LineSerialPort);
}

export async function createEngineHarness(
  configPatch: Partial<StandConfig> = {},
  fakePort = new FakeLineSerialPort({
    onWrite: (payload, port) => {
      if (isJsonPacket(payload) && payload.cmd === "PING") {
        port.emitAck("PING");
      }
    }
  })
): Promise<{
  baseDir: string;
  engine: ControlEngine;
  ecu: EcuClient;
  fakePort: FakeLineSerialPort;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), "innospace-tests-"));
  const store = new ConfigStore(baseDir);
  await store.save({
    ...defaultConfig,
    ...configPatch,
    serial: {
      ...defaultConfig.serial,
      portPath: "/dev/fake-ecu",
      ...(configPatch.serial ?? {})
    }
  });

  const logger = new CsvLogger(baseDir);
  const recorder = new RecorderService(baseDir);
  const ecu = createValidatedEcu(fakePort);
  const engine = new ControlEngine(store, logger, recorder, ecu);
  await engine.initialize();
  return { baseDir, engine, ecu, fakePort };
}

export async function cleanupEngineHarness(engine: ControlEngine, baseDir: string): Promise<void> {
  await engine.shutdown();
  await rm(baseDir, { recursive: true, force: true });
}
