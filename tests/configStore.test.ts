import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigStore } from "../electron/configStore";
import { ControlEngine } from "../electron/controlEngine";
import { CsvLogger } from "../electron/csvLogger";
import { RecorderService } from "../electron/recorder";

describe("ConfigStore recovery behavior", () => {
  it("preserves a corrupt config file and returns defaults with a warning", async () => {
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "innospace-config-"));
    const configPath = path.join(baseDir, "stand-config.json");
    const raw = "{not valid json";

    try {
      await writeFile(configPath, raw, "utf8");
      const store = new ConfigStore(baseDir);
      const result = await store.load();

      expect(result.warning).toContain("left unchanged");
      expect(result.config.serial.portPath).toBe("");
      expect(await readFile(configPath, "utf8")).toBe(raw);
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it("repairs invalid relay channels on load without overwriting the source file", async () => {
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "innospace-config-"));
    const configPath = path.join(baseDir, "stand-config.json");
    const raw = JSON.stringify(
      {
        serial: {
          portPath: "/dev/fake-ecu",
          baud: 460800,
          transportMode: "USB"
        },
        outputs: [
          {
            id: "press_2",
            name: "Fuel Tank Press",
            kind: "VALVE",
            valveType: "NC",
            role: "PRESS_2",
            address: { channel: 7 },
            critical: false
          },
          {
            id: "ch4_main",
            name: "MFV",
            kind: "VALVE",
            valveType: "NC",
            role: "CH4_MAIN",
            address: { channel: 7 },
            critical: true
          },
          {
            id: "press_1",
            name: "Ox Tank Press",
            kind: "VALVE",
            valveType: "NC",
            role: "PRESS_1",
            address: { channel: 12 },
            critical: false
          },
          {
            id: "gox_main",
            name: "MOV",
            kind: "VALVE",
            valveType: "NC",
            role: "GOX_MAIN",
            address: { channel: 2 },
            critical: true
          },
          {
            id: "spark_power",
            name: "Igniter 1",
            kind: "SPARK",
            role: "SPARK_POWER",
            address: { channel: 5 },
            critical: true
          },
          {
            id: "spare_8",
            name: "Igniter 2 (backup)",
            kind: "SPARK",
            role: "GENERIC",
            address: { channel: 6 },
            critical: true
          }
        ],
        armPreset: [],
        autosequenceTemplate: [],
        policy: {
          manualAllowsCritical: false,
          abortRequiresClear: true
        },
        pressureCalibration: {
          faultLowVoltage: 0.01,
          channels: {
            p1_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p2_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p3_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p4_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p5_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p6_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p7_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p8_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" },
            p9_v: { enabled: false, voltageLow: 0, valueLow: 0, voltageHigh: 3.3, valueHigh: 25, unit: "bar" }
          }
        },
        loadCellCalibration: {
          enabled: false,
          mode: "TWO_POINT",
          rawLow: 0,
          valueLow: 0,
          rawHigh: 1000,
          valueHigh: 1000,
          points: [],
          unit: "N"
        },
        thermocoupleCalibration: {
          channels: {
            tc1C: { enabled: false, gain: 1, offset: 0 },
            tc2C: { enabled: false, gain: 1, offset: 0 },
            tc3C: { enabled: false, gain: 1, offset: 0 },
            tc4C: { enabled: false, gain: 1, offset: 0 }
          }
        }
      },
      null,
      2
    );

    let engine: ControlEngine | null = null;
    try {
      await writeFile(configPath, raw, "utf8");
      const store = new ConfigStore(baseDir);
      const logger = new CsvLogger(baseDir);
      const recorder = new RecorderService(baseDir);
      engine = new ControlEngine(store, logger, recorder);
      await engine.initialize();

      const snapshot = engine.getSnapshot().snapshot;
      expect(snapshot.config.outputs.find((output) => output.id === "press_1")?.address.channel).toBe(8);
      expect(snapshot.config.outputs.find((output) => output.id === "ch4_main")?.address.channel).toBe(1);
      expect(await readFile(configPath, "utf8")).toBe(raw);
      expect(snapshot.faults.some((fault) => fault.message.includes("invalid relay channel"))).toBe(true);
    } finally {
      if (engine) {
        await engine.shutdown();
      }
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it("migrates legacy step-based autosequence configs into activation windows on load", async () => {
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "innospace-config-"));
    const configPath = path.join(baseDir, "stand-config.json");

    try {
      await writeFile(
        configPath,
        JSON.stringify(
          {
            serial: {
              portPath: "/dev/fake-ecu",
              baud: 460800,
              transportMode: "USB"
            },
            outputs: [
              {
                id: "press_2",
                name: "Fuel Tank Press",
                kind: "VALVE",
                valveType: "NC",
                role: "PRESS_2",
                address: { channel: 7 },
                critical: false
              },
              {
                id: "ch4_main",
                name: "MFV",
                kind: "VALVE",
                valveType: "NC",
                role: "CH4_MAIN",
                address: { channel: 1 },
                critical: true
              },
              {
                id: "press_1",
                name: "GOx Tank Press",
                kind: "VALVE",
                valveType: "NC",
                role: "PRESS_1",
                address: { channel: 8 },
                critical: false
              },
              {
                id: "gox_main",
                name: "MOV",
                kind: "VALVE",
                valveType: "NC",
                role: "GOX_MAIN",
                address: { channel: 2 },
                critical: true
              },
              {
                id: "spark_power",
                name: "Igniter 1",
                kind: "SPARK",
                role: "SPARK_POWER",
                address: { channel: 5 },
                critical: true
              },
              {
                id: "spare_8",
                name: "Igniter 2 (backup)",
                kind: "SPARK",
                role: "GENERIC",
                address: { channel: 6 },
                critical: true
              }
            ],
            armPreset: [],
            autosequenceTemplate: [
              {
                id: "spark_on",
                name: "Ignition On",
                delayMs: 0,
                actions: [{ kind: "SET_COIL", outputId: "spark_power", energized: true }]
              },
              {
                id: "open_main",
                name: "Open Main Valves",
                delayMs: 1000,
                actions: [
                  { kind: "SET_VALVE_POSITION", outputId: "gox_main", open: true },
                  { kind: "SET_VALVE_POSITION", outputId: "ch4_main", open: true }
                ]
              },
              {
                id: "hold",
                name: "Hold",
                delayMs: 3000,
                actions: []
              },
              {
                id: "shutdown",
                name: "Shutdown",
                delayMs: 0,
                actions: [
                  { kind: "SET_VALVE_POSITION", outputId: "gox_main", open: false },
                  { kind: "SET_VALVE_POSITION", outputId: "ch4_main", open: false },
                  { kind: "SET_COIL", outputId: "spark_power", energized: false }
                ]
              }
            ],
            policy: {
              manualAllowsCritical: false,
              abortRequiresClear: true
            }
          },
          null,
          2
        ),
        "utf8"
      );

      const store = new ConfigStore(baseDir);
      const result = await store.load();

      expect(result.warning).toBeNull();
      expect(result.config.autosequenceTemplate).toHaveLength(3);
      expect(result.config.autosequenceTemplate.find((window) => window.outputId === "spark_power")).toMatchObject({
        startAtMs: 0,
        durationMs: 4000
      });
      expect(result.config.autosequenceTemplate.find((window) => window.outputId === "gox_main")).toMatchObject({
        startAtMs: 1000,
        durationMs: 3000
      });
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });
});
