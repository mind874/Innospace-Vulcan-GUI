import { contextBridge, ipcRenderer } from "electron";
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

type SnapshotListener = (payload: IpcGetSnapshotResponse) => void;

const api = {
  getSnapshot: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:getSnapshot"),
  listPorts: (): Promise<SerialPortInfo[]> => ipcRenderer.invoke("stand:listPorts"),
  connectPorts: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:connectPorts"),
  disconnectPorts: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:disconnectPorts"),
  setMode: (mode: ModeCommand): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:setMode", mode),
  abort: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:abort"),
  clearAbort: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:clearAbort"),
  setOutput: (
    outputId: string,
    payload: { open?: boolean; coilEnergized?: boolean }
  ): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:setOutput", outputId, payload),
  startAutoseq: (windows: AutosequenceWindow[] | null): Promise<IpcGetSnapshotResponse> =>
    ipcRenderer.invoke("stand:startAutoseq", windows),
  stopAutoseq: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:stopAutoseq"),
  updateAutoseqTemplate: (windows: AutosequenceWindow[]): Promise<IpcGetSnapshotResponse> =>
    ipcRenderer.invoke("stand:updateAutoseqTemplate", windows),
  updateConfig: (config: StandConfig): Promise<IpcGetSnapshotResponse> =>
    ipcRenderer.invoke("stand:updateConfig", config),
  clearEvents: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:clearEvents"),
  startRecording: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:startRecording"),
  stopRecording: (): Promise<IpcGetSnapshotResponse> => ipcRenderer.invoke("stand:stopRecording"),
  listRecordings: (): Promise<RecordingSummary[]> => ipcRenderer.invoke("stand:listRecordings"),
  exportRecording: (recordingId?: string): Promise<ExportRecordingResult> =>
    ipcRenderer.invoke("stand:exportRecording", recordingId),
  importReplay: (): Promise<ImportReplayResult> => ipcRenderer.invoke("stand:importReplay"),
  getReplayData: (replayId: string): Promise<ReplayData> => ipcRenderer.invoke("stand:getReplayData", replayId),
  subscribeSnapshot: (listener: SnapshotListener): (() => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: IpcGetSnapshotResponse) => {
      listener(payload);
    };
    ipcRenderer.on("stand:snapshot", wrapped);
    return () => {
      ipcRenderer.removeListener("stand:snapshot", wrapped);
    };
  }
};

contextBridge.exposeInMainWorld("standApi", api);
