import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import type { OpenDialogOptions, SaveDialogOptions } from "electron";
import type {
  AutosequenceWindow,
  ExportRecordingResult,
  ImportReplayResult,
  ModeCommand,
  RecordingSummary,
  ReplayData,
  StandConfig
} from "@shared/types";
import { ConfigStore } from "./configStore";
import { ControlEngine } from "./controlEngine";
import { CsvLogger } from "./csvLogger";
import { RecorderService } from "./recorder";

const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

let mainWindow: BrowserWindow | null = null;
let controlEngine: ControlEngine | null = null;
let quitInFlight = false;

function ensureEngine(): ControlEngine {
  if (!controlEngine) throw new Error("Control engine not initialized");
  return controlEngine;
}

async function createWindow(): Promise<void> {
  const preloadPath = path.join(app.getAppPath(), "dist-electron", "preload.cjs");

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 940,
    minWidth: 1100,
    minHeight: 760,
    backgroundColor: "#090b12",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  if (VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(VITE_DEV_SERVER_URL);
  } else {
    const rendererPath = path.join(app.getAppPath(), "dist-renderer", "index.html");
    await mainWindow.loadFile(rendererPath);
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function broadcastSnapshot(): void {
  if (!mainWindow) return;
  const snapshot = ensureEngine().getSnapshot();
  mainWindow.webContents.send("stand:snapshot", snapshot);
}

function registerIpc(): void {
  ipcMain.handle("stand:getSnapshot", async () => {
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:listPorts", async () => {
    return ensureEngine().listSerialPorts();
  });

  ipcMain.handle("stand:connectPorts", async () => {
    await ensureEngine().connectPorts();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:disconnectPorts", async () => {
    await ensureEngine().disconnectPorts();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:setMode", async (_evt, mode: ModeCommand) => {
    await ensureEngine().setMode(mode);
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:abort", async () => {
    await ensureEngine().abort();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:clearAbort", async () => {
    await ensureEngine().clearAbort();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle(
    "stand:setOutput",
    async (_evt, outputId: string, payload: { open?: boolean; coilEnergized?: boolean }) => {
      await ensureEngine().setOutputValue(outputId, payload);
      return ensureEngine().getSnapshot();
    }
  );

  ipcMain.handle("stand:startAutoseq", async (_evt, windows: AutosequenceWindow[] | null) => {
    await ensureEngine().startAutosequence(windows);
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:stopAutoseq", async () => {
    await ensureEngine().stopAutosequence();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:updateAutoseqTemplate", async (_evt, windows: AutosequenceWindow[]) => {
    await ensureEngine().updateAutosequenceTemplate(windows);
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:updateConfig", async (_evt, config: StandConfig) => {
    await ensureEngine().updateConfig(config);
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:clearEvents", async () => {
    await ensureEngine().clearFaults();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:startRecording", async () => {
    await ensureEngine().startRecording();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:stopRecording", async () => {
    await ensureEngine().stopRecording();
    return ensureEngine().getSnapshot();
  });

  ipcMain.handle("stand:listRecordings", async () => {
    const recordings: RecordingSummary[] = await ensureEngine().listRecordings();
    return recordings;
  });

  ipcMain.handle("stand:exportRecording", async (_evt, recordingId?: string) => {
    const state = ensureEngine().getSnapshot().snapshot.recording;
    const defaultName = `${recordingId || state.recordingId || "recording"}.isrec`;
    const dialogOptions: SaveDialogOptions = {
      title: "Export Recording",
      defaultPath: defaultName,
      filters: [{ name: "Innospace Recording", extensions: ["isrec"] }]
    };
    const response = mainWindow
      ? await dialog.showSaveDialog(mainWindow, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions);
    if (response.canceled || !response.filePath) {
      const cancelled: ExportRecordingResult = { ok: false, path: "", error: "Cancelled" };
      return cancelled;
    }

    const result = await ensureEngine().exportRecording(recordingId || "", response.filePath);
    return result;
  });

  ipcMain.handle("stand:importReplay", async () => {
    const dialogOptions: OpenDialogOptions = {
      title: "Import Replay Bundle",
      properties: ["openFile"],
      filters: [{ name: "Innospace Recording", extensions: ["isrec"] }]
    };
    const response = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (response.canceled || response.filePaths.length === 0) {
      const cancelled: ImportReplayResult = { ok: false, replayId: "", error: "Cancelled" };
      return cancelled;
    }

    return ensureEngine().importReplay(response.filePaths[0] ?? "");
  });

  ipcMain.handle("stand:getReplayData", async (_evt, replayId: string) => {
    const replay: ReplayData = await ensureEngine().getReplayData(replayId);
    return replay;
  });
}

app.whenReady().then(async () => {
  const userData = app.getPath("userData");
  const configStore = new ConfigStore(userData);
  const logger = new CsvLogger(userData);
  const recorder = new RecorderService(userData);
  controlEngine = new ControlEngine(configStore, logger, recorder);
  await controlEngine.initialize();

  controlEngine.on("snapshot", () => broadcastSnapshot());

  registerIpc();
  await createWindow();

  if (mainWindow) {
    broadcastSnapshot();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", (event) => {
  if (quitInFlight) return;
  if (!controlEngine) return;

  event.preventDefault();
  quitInFlight = true;

  void controlEngine
    .shutdown()
    .catch((err) => {
      console.error("Failed to shutdown control engine cleanly", err);
    })
    .finally(() => {
      controlEngine = null;
      app.quit();
    });
});
