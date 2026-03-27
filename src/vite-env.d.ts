/// <reference types="vite/client" />

import type {
  AutosequenceWindow,
  ExportRecordingResult,
  ImportReplayResult,
  IpcGetSnapshotResponse,
  ModeCommand,
  RecordingSummary,
  ReplayData,
  SerialPortInfo,
  StandConfig
} from "@shared/types";

declare global {
  interface Window {
    standApi: {
      getSnapshot: () => Promise<IpcGetSnapshotResponse>;
      listPorts: () => Promise<SerialPortInfo[]>;
      connectPorts: () => Promise<IpcGetSnapshotResponse>;
      disconnectPorts: () => Promise<IpcGetSnapshotResponse>;
      setMode: (mode: ModeCommand) => Promise<IpcGetSnapshotResponse>;
      abort: () => Promise<IpcGetSnapshotResponse>;
      clearAbort: () => Promise<IpcGetSnapshotResponse>;
      setOutput: (
        outputId: string,
        payload: { open?: boolean; coilEnergized?: boolean }
      ) => Promise<IpcGetSnapshotResponse>;
      startAutoseq: (windows: AutosequenceWindow[] | null) => Promise<IpcGetSnapshotResponse>;
      stopAutoseq: () => Promise<IpcGetSnapshotResponse>;
      updateAutoseqTemplate: (windows: AutosequenceWindow[]) => Promise<IpcGetSnapshotResponse>;
      updateConfig: (config: StandConfig) => Promise<IpcGetSnapshotResponse>;
      clearEvents: () => Promise<IpcGetSnapshotResponse>;
      startRecording: () => Promise<IpcGetSnapshotResponse>;
      stopRecording: () => Promise<IpcGetSnapshotResponse>;
      listRecordings: () => Promise<RecordingSummary[]>;
      exportRecording: (recordingId?: string) => Promise<ExportRecordingResult>;
      importReplay: () => Promise<ImportReplayResult>;
      getReplayData: (replayId: string) => Promise<ReplayData>;
      subscribeSnapshot: (listener: (payload: IpcGetSnapshotResponse) => void) => () => void;
    };
  }
}

export {};
