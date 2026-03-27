import { describe, expect, it } from "vitest";
import { cleanupEngineHarness, createEngineHarness, FakeLineSerialPort } from "./testDoubles";

describe("ControlEngine safety transactions", () => {
  it("safes energized outputs before entering MANUAL", async () => {
    const fakePort = new FakeLineSerialPort({
      onWrite: (payload, port) => {
        if (typeof payload !== "string" && payload.cmd === "PING") {
          port.emitAck("PING");
        }
      }
    });
    const { engine, ecu, baseDir } = await createEngineHarness({}, fakePort);

    try {
      await ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 });
      await engine.setMode("ARM");
      await engine.setOutputValue("gox_main", { open: true });
      const writeCountBeforeManual = fakePort.writes.length;

      await engine.setMode("MANUAL");

      const writes = fakePort.writes.slice(writeCountBeforeManual);
      const snapshot = engine.getSnapshot().snapshot;
      expect(snapshot.mode).toBe("MANUAL");
      expect(snapshot.outputs.every((output) => output.coilEnergized === false)).toBe(true);
      expect(writes.some((payload) => payload.cmd === "SET_RELAY" && payload.ch === 2 && payload.val === 0)).toBe(true);
      expect(writes.some((payload) => payload.cmd === "DISARM")).toBe(true);
      expect(writes.some((payload) => payload.cmd === "SET_MANUAL" && payload.val === 1)).toBe(true);
    } finally {
      await cleanupEngineHarness(engine, baseDir);
    }
  });

  it("rolls back to SAFE when ARM preset application fails", async () => {
    const armRelayWrites = new Map<string, number>();
    const fakePort = new FakeLineSerialPort({
      onWrite: (payload, port) => {
        if (typeof payload === "string") return;
        if (payload.cmd === "PING") {
          port.emitAck("PING");
          return;
        }
        if (payload.cmd === "SET_RELAY" && payload.ch === 8 && payload.val === 0) {
          const key = `${payload.ch}:${payload.val}`;
          const count = (armRelayWrites.get(key) ?? 0) + 1;
          armRelayWrites.set(key, count);
          if (count === 2) {
            throw new Error("preset relay failed");
          }
        }
      }
    });
    const { engine, ecu, baseDir } = await createEngineHarness({}, fakePort);

    try {
      await ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 });

      await expect(engine.setMode("ARM")).rejects.toThrow("preset relay failed");

      const snapshot = engine.getSnapshot().snapshot;
      expect(snapshot.mode).toBe("SAFE");
      expect(snapshot.outputs.every((output) => output.coilEnergized === false)).toBe(true);
      expect(fakePort.writes.some((payload) => payload.cmd === "DISARM")).toBe(true);
    } finally {
      await cleanupEngineHarness(engine, baseDir);
    }
  });

  it("falls back to relay safing when ABORT write fails", async () => {
    const fakePort = new FakeLineSerialPort({
      onWrite: (payload, port) => {
        if (typeof payload === "string") return;
        if (payload.cmd === "PING") {
          port.emitAck("PING");
          return;
        }
        if (payload.cmd === "ABORT") {
          throw new Error("abort write failed");
        }
      }
    });
    const { engine, ecu, baseDir } = await createEngineHarness({}, fakePort);

    try {
      await ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 });
      await engine.setMode("ARM");
      await engine.setOutputValue("gox_main", { open: true });

      await engine.abort();

      const snapshot = engine.getSnapshot().snapshot;
      expect(snapshot.abortActive).toBe(true);
      expect(snapshot.mode).toBe("ABORTED_SAFE");
      expect(snapshot.outputs.every((output) => output.coilEnergized === false)).toBe(true);
      expect(fakePort.writes.some((payload) => payload.cmd === "SET_RELAY" && payload.ch === 2 && payload.val === 0)).toBe(true);
    } finally {
      await cleanupEngineHarness(engine, baseDir);
    }
  });

  it("does not fake a safe state when ABORT and relay fallback both fail", async () => {
    let abortAttempted = false;
    const fakePort = new FakeLineSerialPort({
      onWrite: (payload, port) => {
        if (typeof payload === "string") return;
        if (payload.cmd === "PING") {
          port.emitAck("PING");
          return;
        }
        if (payload.cmd === "ABORT") {
          abortAttempted = true;
          throw new Error("abort write failed");
        }
        if (abortAttempted && payload.cmd === "SET_RELAY" && payload.val === 0) {
          throw new Error("relay fallback failed");
        }
      }
    });
    const { engine, ecu, baseDir } = await createEngineHarness({}, fakePort);

    try {
      await ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 });
      await engine.setMode("ARM");
      await engine.setOutputValue("gox_main", { open: true });

      await expect(engine.abort()).rejects.toThrow("relay fallback failed");

      const snapshot = engine.getSnapshot().snapshot;
      expect(snapshot.mode).toBe("ARM");
      expect(snapshot.abortActive).toBe(false);
      expect(snapshot.outputs.find((output) => output.outputId === "gox_main")?.physicalOpen).toBe(true);
    } finally {
      await cleanupEngineHarness(engine, baseDir);
    }
  });

  it("safes old relay mappings before applying a new config", async () => {
    const fakePort = new FakeLineSerialPort({
      onWrite: (payload, port) => {
        if (typeof payload !== "string" && payload.cmd === "PING") {
          port.emitAck("PING");
        }
      }
    });
    const { engine, ecu, baseDir } = await createEngineHarness({}, fakePort);

    try {
      await ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 });
      await engine.setMode("ARM");
      await engine.setOutputValue("press_1", { open: true });

      const nextConfig = engine.getSnapshot().snapshot.config;
      nextConfig.outputs = nextConfig.outputs.map((output) =>
        output.id === "press_1"
          ? {
              ...output,
              address: {
                ...output.address,
                channel: 3
              }
            }
          : output
      );
      const writeCountBeforeUpdate = fakePort.writes.length;

      await engine.updateConfig(nextConfig);

      const writes = fakePort.writes.slice(writeCountBeforeUpdate);
      const snapshot = engine.getSnapshot().snapshot;
      expect(writes.some((payload) => payload.cmd === "SET_RELAY" && payload.ch === 8 && payload.val === 0)).toBe(true);
      expect(snapshot.config.outputs.find((output) => output.id === "press_1")?.address.channel).toBe(3);
      expect(snapshot.mode).toBe("SAFE");
    } finally {
      await cleanupEngineHarness(engine, baseDir);
    }
  });

  it("keeps all outputs safe on ARM entry while allowing later manual valve control", async () => {
    const fakePort = new FakeLineSerialPort({
      onConnect: (port) => {
        port.emitLegacyCsvTelemetry();
      },
      onWrite: (payload, port) => {
        if (typeof payload === "string" && payload !== "status") {
          port.emitLegacyAck(payload);
        }
      }
    });
    const { engine, ecu, baseDir } = await createEngineHarness({}, fakePort);

    try {
      await ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 });

      await engine.setMode("ARM");

      const snapshot = engine.getSnapshot().snapshot;
      expect(snapshot.mode).toBe("ARM");
      expect(snapshot.outputs.find((output) => output.outputId === "press_1")?.physicalOpen).toBe(false);
      expect(snapshot.outputs.find((output) => output.outputId === "press_2")?.physicalOpen).toBe(false);
      expect(snapshot.outputs.find((output) => output.outputId === "gox_main")?.physicalOpen).toBe(false);
      expect(snapshot.outputs.find((output) => output.outputId === "ch4_main")?.physicalOpen).toBe(false);
      expect(snapshot.outputs.find((output) => output.outputId === "spark_power")?.coilEnergized).toBe(false);
      expect(fakePort.rawWrites).toContain("r8 off");
      expect(fakePort.rawWrites).toContain("r7 off");
      expect(fakePort.rawWrites).toContain("r2 off");
      expect(fakePort.rawWrites).toContain("r1 off");
      expect(fakePort.rawWrites).toContain("r5 off");

      await engine.setOutputValue("press_1", { open: true });
      await engine.setOutputValue("press_2", { open: true });

      const afterManualOpen = engine.getSnapshot().snapshot;
      expect(afterManualOpen.outputs.find((output) => output.outputId === "press_1")?.physicalOpen).toBe(true);
      expect(afterManualOpen.outputs.find((output) => output.outputId === "press_2")?.physicalOpen).toBe(true);
      expect(fakePort.rawWrites).toContain("r8 on");
      expect(fakePort.rawWrites).toContain("r7 on");
    } finally {
      await cleanupEngineHarness(engine, baseDir);
    }
  });

  it("fires the igniter output during autosequence on the configured relay channel", async () => {
    const fakePort = new FakeLineSerialPort({
      onConnect: (port) => {
        port.emitLegacyCsvTelemetry();
      },
      onWrite: (payload, port) => {
        if (typeof payload === "string" && payload !== "status") {
          port.emitLegacyAck(payload);
        }
      }
    });
    const { engine, ecu, baseDir } = await createEngineHarness({}, fakePort);

    try {
      await ecu.connect("/dev/fake-ecu", 460800, { validationTimeoutMs: 25 });
      await engine.setMode("ARM");

      await engine.startAutosequence([
        {
          id: "spark_on",
          name: "Ignition On",
          outputId: "spark_power",
          startAtMs: 0,
          durationMs: 16
        },
        {
          id: "mov_open",
          name: "Open MOV",
          outputId: "gox_main",
          startAtMs: 6,
          durationMs: 12
        }
      ]);

      await new Promise((resolve) => setTimeout(resolve, 45));

      const snapshot = engine.getSnapshot().snapshot;
      expect(fakePort.rawWrites).toContain("r5 on");
      expect(fakePort.rawWrites).toContain("r5 off");
      expect(fakePort.rawWrites).toContain("r2 on");
      expect(fakePort.rawWrites).toContain("r2 off");
      expect(snapshot.mode).toBe("ARM");
      expect(snapshot.outputs.find((output) => output.outputId === "spark_power")?.coilEnergized).toBe(false);
      expect(snapshot.outputs.find((output) => output.outputId === "gox_main")?.physicalOpen).toBe(false);
    } finally {
      await cleanupEngineHarness(engine, baseDir);
    }
  });
});
