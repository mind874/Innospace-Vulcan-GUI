import { describe, expect, it } from "vitest";
import {
  autosequenceWindowEndMs,
  compileAutosequenceWindows,
  convertLegacyAutosequenceStepsToWindows,
  findAutosequenceWindowConflicts
} from "../shared/autosequence";
import { defaultConfig } from "../shared/defaults";

describe("autosequence helpers", () => {
  it("converts legacy delayed steps into activation windows", () => {
    const windows = convertLegacyAutosequenceStepsToWindows(
      [
        {
          id: "spark_on",
          name: "Ignition On",
          delayMs: 0,
          actions: [{ kind: "SET_COIL", outputId: "spark_power", energized: true }]
        },
        {
          id: "open_main",
          name: "Open Main",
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
      defaultConfig.outputs
    );

    expect(windows).toHaveLength(3);
    expect(windows.find((window) => window.outputId === "spark_power")).toMatchObject({
      startAtMs: 0,
      durationMs: 4000
    });
    expect(windows.find((window) => window.outputId === "gox_main")).toMatchObject({
      startAtMs: 1000,
      durationMs: 3000
    });
    expect(windows.find((window) => window.outputId === "ch4_main")).toMatchObject({
      startAtMs: 1000,
      durationMs: 3000
    });
  });

  it("compiles windows into ordered activation and safe-off events", () => {
    const windows = [
      {
        id: "spark",
        name: "Ignition On",
        outputId: "spark_power",
        startAtMs: 0,
        durationMs: 20
      },
      {
        id: "mov",
        name: "Open MOV",
        outputId: "gox_main",
        startAtMs: 10,
        durationMs: 15
      }
    ];

    expect(findAutosequenceWindowConflicts(windows)).toHaveLength(0);

    const events = compileAutosequenceWindows(windows, defaultConfig.outputs);

    expect(events.map((event) => event.atMs)).toEqual([0, 10, 20, 25]);
    expect(events[0]?.actions).toEqual([{ outputId: "spark_power", active: true }]);
    expect(events[1]?.actions).toEqual([{ outputId: "gox_main", active: true }]);
    expect(events[2]?.actions).toEqual([{ outputId: "spark_power", active: false }]);
    expect(events[3]?.actions).toEqual([{ outputId: "gox_main", active: false }]);
    expect(autosequenceWindowEndMs(windows[1])).toBe(25);
  });
});
