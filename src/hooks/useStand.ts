import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AutosequenceWindow,
  ExportRecordingResult,
  ImportReplayResult,
  IpcGetSnapshotResponse,
  ModeCommand,
  RecordingSummary,
  ReplayData,
  SerialPortInfo,
  StandConfig,
  StandSnapshot
} from "@shared/types";

export interface StandActions {
  refreshPorts: () => Promise<void>;
  connectPorts: () => Promise<void>;
  disconnectPorts: () => Promise<void>;
  setMode: (mode: ModeCommand) => Promise<void>;
  abort: () => Promise<void>;
  clearAbort: () => Promise<void>;
  setValveOpen: (outputId: string, open: boolean) => Promise<void>;
  setCoilState: (outputId: string, coilEnergized: boolean) => Promise<void>;
  startAutoseq: (windows: AutosequenceWindow[] | null) => Promise<void>;
  stopAutoseq: () => Promise<void>;
  updateAutoseqTemplate: (windows: AutosequenceWindow[]) => Promise<void>;
  updateConfig: (config: StandConfig) => Promise<void>;
  clearEvents: () => Promise<void>;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<void>;
  listRecordings: () => Promise<RecordingSummary[]>;
  exportRecording: (recordingId?: string) => Promise<ExportRecordingResult>;
  importReplay: () => Promise<ImportReplayResult>;
  getReplayData: (replayId: string) => Promise<ReplayData>;
}

export function useStand(): {
  snapshot: StandSnapshot | null;
  sessionDir: string;
  ports: SerialPortInfo[];
  actions: StandActions;
  busy: boolean;
  error: string;
} {
  const [snapshot, setSnapshot] = useState<StandSnapshot | null>(null);
  const [sessionDir, setSessionDir] = useState<string>("");
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const applyResponse = useCallback((payload: IpcGetSnapshotResponse) => {
    setSnapshot(payload.snapshot);
    setSessionDir(payload.session.sessionDir);
  }, []);

  useEffect(() => {
    let mounted = true;

    window.standApi
      .getSnapshot()
      .then((payload) => {
        if (!mounted) return;
        applyResponse(payload);
      })
      .catch((err) => {
        if (!mounted) return;
        setError(String(err));
      });

    const unsubscribe = window.standApi.subscribeSnapshot((payload) => {
      if (!mounted) return;
      applyResponse(payload);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [applyResponse]);

  const run = useCallback(async (fn: () => Promise<IpcGetSnapshotResponse>) => {
    setBusy(true);
    setError("");
    try {
      const payload = await fn();
      applyResponse(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [applyResponse]);

  const actions = useMemo<StandActions>(() => {
    return {
      refreshPorts: async () => {
        try {
          setPorts(await window.standApi.listPorts());
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      },
      connectPorts: async () => run(() => window.standApi.connectPorts()),
      disconnectPorts: async () => run(() => window.standApi.disconnectPorts()),
      setMode: async (mode) => run(() => window.standApi.setMode(mode)),
      abort: async () => run(() => window.standApi.abort()),
      clearAbort: async () => run(() => window.standApi.clearAbort()),
      setValveOpen: async (outputId, open) => run(() => window.standApi.setOutput(outputId, { open })),
      setCoilState: async (outputId, coilEnergized) =>
        run(() => window.standApi.setOutput(outputId, { coilEnergized })),
      startAutoseq: async (steps) => run(() => window.standApi.startAutoseq(steps)),
      stopAutoseq: async () => run(() => window.standApi.stopAutoseq()),
      updateAutoseqTemplate: async (steps) => run(() => window.standApi.updateAutoseqTemplate(steps)),
      updateConfig: async (config) => run(() => window.standApi.updateConfig(config)),
      clearEvents: async () => run(() => window.standApi.clearEvents()),
      startRecording: async () => run(() => window.standApi.startRecording()),
      stopRecording: async () => run(() => window.standApi.stopRecording()),
      listRecordings: async () => {
        try {
          return await window.standApi.listRecordings();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          return [];
        }
      },
      exportRecording: async (recordingId) => {
        setBusy(true);
        setError("");
        try {
          return await window.standApi.exportRecording(recordingId);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          return { ok: false, path: "", error: message };
        } finally {
          setBusy(false);
        }
      },
      importReplay: async () => {
        setBusy(true);
        setError("");
        try {
          return await window.standApi.importReplay();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          return { ok: false, replayId: "", error: message };
        } finally {
          setBusy(false);
        }
      },
      getReplayData: async (replayId) => {
        try {
          return await window.standApi.getReplayData(replayId);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          throw err;
        }
      }
    };
  }, [applyResponse, run]);

  return {
    snapshot,
    sessionDir,
    ports,
    actions,
    busy,
    error
  };
}
