import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../shared/defaults";
import type { FaultEvent, RecordedEvent, TelemetryPoint } from "../shared/types";
import { RecorderService } from "../electron/recorder";

describe("RecorderService replay bundles", () => {
  it("preserves added telemetry fields and faults through export/import", async () => {
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "innospace-recorder-"));
    const recorder = new RecorderService(baseDir);

    try {
      await recorder.start(defaultConfig.outputs);

      const telemetry: TelemetryPoint = {
        timestampMs: 1,
        forceN: 10,
        pressureBar: 11,
        p4Bar: 4,
        p5Bar: 5,
        p6Bar: 6,
        p7Bar: 7,
        dp1Bar: 1.5,
        dp2Bar: 2.5,
        currentMa: 12,
        tempC: 13
      };
      const event: RecordedEvent = {
        tsMs: 2,
        kind: "MODE_CHANGE",
        source: "CONTROL",
        mode: "SAFE",
        message: "SAFE->SAFE"
      };
      const fault: FaultEvent = {
        timestampMs: 3,
        level: "WARN",
        source: "CONTROL",
        message: "fault persisted"
      };

      recorder.appendTelemetry(telemetry, "SAFE");
      recorder.appendEvent(event);
      recorder.appendFault(fault);
      await recorder.stop();

      const exportPath = path.join(baseDir, "roundtrip.isrec");
      const state = recorder.getState();
      const exportResult = await recorder.exportRecording(state.recordingId || "", exportPath);
      expect(exportResult.ok).toBe(true);

      const importResult = await recorder.importReplay(exportPath);
      expect(importResult.ok).toBe(true);

      const replay = recorder.getReplayData(importResult.replayId);
      expect(replay.telemetry[0]?.p4Bar).toBe(4);
      expect(replay.telemetry[0]?.dp2Bar).toBe(2.5);
      expect(replay.faults).toHaveLength(1);
      expect(replay.faults[0]?.message).toBe("fault persisted");
      expect(replay.outputs).toHaveLength(defaultConfig.outputs.length);
      expect(replay.outputs[0]?.id).toBe(defaultConfig.outputs[0]?.id);
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });
});
