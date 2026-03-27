import { describe, expect, it } from "vitest";
import { EcuClient } from "../electron/ecuClient";
import type { LineSerialPort } from "../electron/lineSerialPort";
import { FakeLineSerialPort } from "./testDoubles";

describe("EcuClient validation", () => {
  it("validates a session from an OK PING frame", async () => {
    const fakePort = new FakeLineSerialPort({
      onWrite: (payload, port) => {
        if (typeof payload !== "string" && payload.cmd === "PING") {
          port.emitAck("PING");
        }
      }
    });
    const ecu = new EcuClient(fakePort as unknown as LineSerialPort);

    await expect(ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 })).resolves.toBeUndefined();
    expect(ecu.ready).toBe(true);
    expect(ecu.connected).toBe(true);

    await ecu.disconnect();
  });

  it("validates a session from telemetry without waiting for a PING ack", async () => {
    const fakePort = new FakeLineSerialPort({
      onConnect: (port) => {
        port.emitTelemetry({ armed: 1 });
      }
    });
    const ecu = new EcuClient(fakePort as unknown as LineSerialPort);

    await expect(ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 })).resolves.toBeUndefined();
    expect(ecu.ready).toBe(true);
    expect(ecu.lastTelemetryAtMs).not.toBeNull();

    await ecu.disconnect();
  });

  it("validates and translates commands for legacy Teensy CSV/text protocol", async () => {
    const fakePort = new FakeLineSerialPort({
      onConnect: (port) => {
        port.emitLegacyCsvTelemetry({ forceN: 42, p1V: 0.33 });
      },
      onWrite: (payload, port) => {
        if (typeof payload === "string" && payload !== "status") {
          port.emitLegacyAck(payload);
        }
      }
    });
    const ecu = new EcuClient(fakePort as unknown as LineSerialPort);

    await expect(ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 })).resolves.toBeUndefined();
    expect(ecu.ready).toBe(true);

    await ecu.arm();
    await ecu.setRelay(1, true);
    await ecu.disarm();

    expect(fakePort.rawWrites).toContain("r1 on");
    expect(fakePort.rawWrites).toContain("all off");

    await ecu.disconnect();
  });

  it("rejects a legacy relay command when the Teensy responds with ERR", async () => {
    const fakePort = new FakeLineSerialPort({
      onConnect: (port) => {
        port.emitLegacyCsvTelemetry();
      },
      onWrite: (payload, port) => {
        if (payload === "r5 on") {
          port.emitLegacyError("igniter rejected");
        }
      }
    });
    const ecu = new EcuClient(fakePort as unknown as LineSerialPort);

    await expect(ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 })).resolves.toBeUndefined();
    await expect(ecu.setRelay(5, true)).rejects.toThrow("igniter rejected");

    await ecu.disconnect();
  });

  it("rejects non-ECU serial noise", async () => {
    const fakePort = new FakeLineSerialPort({
      onConnect: (port) => {
        port.emitLine("bootloader ready");
      }
    });
    const ecu = new EcuClient(fakePort as unknown as LineSerialPort);

    await expect(ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 })).rejects.toThrow(
      "validation timed out"
    );
    expect(ecu.ready).toBe(false);
    expect(ecu.connected).toBe(false);
  });
});
