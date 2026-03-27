import { EventEmitter } from "node:events";
import { access } from "node:fs/promises";
import { SerialPort } from "serialport";
import { ReadlineParser } from "@serialport/parser-readline";
import type { SerialPortInfo } from "@shared/types";

interface LineSerialEvents {
  line: (line: string) => void;
  open: () => void;
  close: () => void;
  error: (message: string) => void;
}

export class LineSerialPort extends EventEmitter {
  private port: SerialPort | null = null;
  private parser: ReadlineParser | null = null;

  private static async resolvePreferredPath(path: string): Promise<string> {
    if (process.platform !== "darwin") return path;
    if (!path.startsWith("/dev/tty.")) return path;

    const cuPath = `/dev/cu.${path.slice("/dev/tty.".length)}`;
    try {
      await access(cuPath);
      return cuPath;
    } catch {
      return path;
    }
  }

  static async listPorts(): Promise<SerialPortInfo[]> {
    const ports = await SerialPort.list();
    const normalized = await Promise.all(
      ports.map(async (p) => ({
        path: await LineSerialPort.resolvePreferredPath(p.path),
        manufacturer: p.manufacturer,
        serialNumber: p.serialNumber,
        vendorId: p.vendorId,
        productId: p.productId
      }))
    );

    const deduped = new Map<string, SerialPortInfo>();
    for (const port of normalized) {
      if (!deduped.has(port.path)) {
        deduped.set(port.path, port);
      }
    }
    return [...deduped.values()];
  }

  get isOpen(): boolean {
    return this.port?.isOpen ?? false;
  }

  async connect(path: string, baudRate: number): Promise<void> {
    await this.disconnect();

    const resolvedPath = await LineSerialPort.resolvePreferredPath(path);
    this.port = new SerialPort({ path: resolvedPath, baudRate, autoOpen: false });
    this.parser = this.port.pipe(new ReadlineParser({ delimiter: "\n" }));

    this.parser.on("data", (line: string) => {
      this.emit("line", line.replace(/\r$/, ""));
    });

    this.port.on("open", () => this.emit("open"));
    this.port.on("close", () => this.emit("close"));
    this.port.on("error", (err) => this.emit("error", err.message));

    await new Promise<void>((resolve, reject) => {
      this.port?.open((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async disconnect(): Promise<void> {
    if (!this.port) return;
    const localPort = this.port;
    this.port = null;
    this.parser = null;

    if (!localPort.isOpen) return;
    await new Promise<void>((resolve, reject) => {
      localPort.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async writeLine(line: string): Promise<void> {
    if (!this.port || !this.port.isOpen) {
      throw new Error("Serial port is not open");
    }

    await new Promise<void>((resolve, reject) => {
      this.port?.write(`${line}\n`, (err) => {
        if (err) {
          reject(err);
          return;
        }
        this.port?.drain((drainErr) => {
          if (drainErr) reject(drainErr);
          else resolve();
        });
      });
    });
  }

  on<K extends keyof LineSerialEvents>(eventName: K, listener: LineSerialEvents[K]): this {
    return super.on(eventName, listener);
  }
}
