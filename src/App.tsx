import type { AutosequenceWindow, PortConnectionPhase } from "@shared/types";
import { useEffect, useMemo, useState } from "react";
import { AutoseqEditor } from "./components/AutoseqEditor";
import { ConfigPanel } from "./components/ConfigPanel";
import { FaultPanel } from "./components/FaultPanel";
import { ModePanel } from "./components/ModePanel";
import { ReplayPanel } from "./components/ReplayPanel";
import { TelemetryPanel } from "./components/TelemetryPanel";
import { ValveGrid } from "./components/ValveGrid";
import { useStand } from "./hooks/useStand";

type ViewTab = "operations" | "autoseq" | "replay" | "config" | "events";

function portStatusLabel(phase: PortConnectionPhase): string {
  switch (phase) {
    case "OPENING":
      return "ECU OPENING";
    case "VALIDATING":
      return "ECU VALIDATING";
    case "READY":
      return "ECU READY";
    case "ERROR":
      return "ECU ERROR";
    case "DISCONNECTED":
    default:
      return "ECU DISCONNECTED";
  }
}

export function App(): JSX.Element {
  const { snapshot, sessionDir, ports, actions, busy, error } = useStand();
  const [activeTab, setActiveTab] = useState<ViewTab>("operations");

  useEffect(() => {
    void actions.refreshPorts();
  }, [actions]);

  const connectedSummary = useMemo(() => {
    if (!snapshot) return "Loading";
    return portStatusLabel(snapshot.ports.phase);
  }, [snapshot]);

  if (!snapshot) {
    return <main className="app-shell">Loading stand snapshot...</main>;
  }

  const isConnected = snapshot.ports.connected;

  const saveTemplate = async (windows: AutosequenceWindow[]): Promise<void> => {
    await actions.updateAutoseqTemplate(windows);
  };

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="app-title-wrap">
          <h1 className="app-title">Innospace Stand Console</h1>
        </div>
        <div className="header-right">
          <nav className="nav-tabs" aria-label="Primary views" role="tablist">
            <button
              type="button"
              role="tab"
              id="tab-operations"
              aria-controls="panel-operations"
              aria-selected={activeTab === "operations"}
              className={`nav-tab ${activeTab === "operations" ? "active" : ""}`}
              onClick={() => setActiveTab("operations")}
            >
              Operations
            </button>
            <button
              type="button"
              role="tab"
              id="tab-autoseq"
              aria-controls="panel-autoseq"
              aria-selected={activeTab === "autoseq"}
              className={`nav-tab ${activeTab === "autoseq" ? "active" : ""}`}
              onClick={() => setActiveTab("autoseq")}
            >
              Autosequence
            </button>
            <button
              type="button"
              role="tab"
              id="tab-replay"
              aria-controls="panel-replay"
              aria-selected={activeTab === "replay"}
              className={`nav-tab ${activeTab === "replay" ? "active" : ""}`}
              onClick={() => setActiveTab("replay")}
            >
              Replay
            </button>
            <button
              type="button"
              role="tab"
              id="tab-config"
              aria-controls="panel-config"
              aria-selected={activeTab === "config"}
              className={`nav-tab ${activeTab === "config" ? "active" : ""}`}
              onClick={() => setActiveTab("config")}
            >
              Configuration
            </button>
            <button
              type="button"
              role="tab"
              id="tab-events"
              aria-controls="panel-events"
              aria-selected={activeTab === "events"}
              className={`nav-tab ${activeTab === "events" ? "active" : ""}`}
              onClick={() => setActiveTab("events")}
            >
              Events
            </button>
          </nav>
          <div className="header-chips">
            <span
              className={`status-chip ${isConnected ? "status-chip-online" : "status-chip-offline"}`}
              aria-live="polite"
            >
              {connectedSummary}
            </span>
            <span className="status-chip">Mode: {snapshot.mode}</span>
            <span className="status-chip">Busy: {busy ? "yes" : "no"}</span>
          </div>
        </div>
      </header>

      <section className="content-area">
        <div
          className={`view-region ${activeTab === "operations" ? "view-region-ops" : ""}`}
        >
          {activeTab === "operations" ? (
            <div
              id="panel-operations"
              role="tabpanel"
              aria-labelledby="tab-operations"
              className="ops-layout"
            >
              <div className="ops-left">
                <ModePanel
                  mode={snapshot.mode}
                  abortActive={snapshot.abortActive}
                  busy={busy}
                  connected={snapshot.ports.connected}
                  connectionPhase={snapshot.ports.phase}
                  autoseqRunning={snapshot.autoseq.running}
                  onSetMode={actions.setMode}
                  onAbort={actions.abort}
                  onClearAbort={actions.clearAbort}
                  onStartAutoseq={() => actions.startAutoseq(null)}
                  onStopAutoseq={actions.stopAutoseq}
                />

                <ValveGrid
                  outputsConfig={snapshot.config.outputs}
                  outputsState={snapshot.outputs}
                  mode={snapshot.mode}
                  manualAllowsCritical={
                    snapshot.config.policy.manualAllowsCritical
                  }
                  autoseqRunning={snapshot.autoseq.running}
                  busy={busy}
                  onSetValveOpen={actions.setValveOpen}
                  onSetCoilState={actions.setCoilState}
                />
              </div>

              <div className="ops-right">
                <TelemetryPanel
                  telemetry={snapshot.telemetry}
                  history={snapshot.telemetryHistory}
                  ports={snapshot.ports}
                  sessionDir={sessionDir}
                  mode={snapshot.mode}
                  recording={snapshot.recording}
                  config={snapshot.config}
                  busy={busy}
                  onStartRecording={actions.startRecording}
                  onStopRecording={actions.stopRecording}
                  onExportRecording={actions.exportRecording}
                />
              </div>
            </div>
          ) : null}

          {activeTab === "autoseq" ? (
            <div
              id="panel-autoseq"
              role="tabpanel"
              aria-labelledby="tab-autoseq"
              className="single-view"
            >
              <AutoseqEditor
                outputs={snapshot.config.outputs}
                template={snapshot.config.autosequenceTemplate}
                running={snapshot.autoseq.running}
                currentStepIndex={snapshot.autoseq.currentStepIndex}
                startedAtMs={snapshot.autoseq.startedAtMs}
                message={snapshot.autoseq.message}
                busy={busy}
                onSaveTemplate={saveTemplate}
                onStart={actions.startAutoseq}
              />
            </div>
          ) : null}

          {activeTab === "config" ? (
            <div
              id="panel-config"
              role="tabpanel"
              aria-labelledby="tab-config"
              className="single-view"
            >
              <ConfigPanel
                config={snapshot.config}
                ports={ports}
                busy={busy}
                portState={snapshot.ports}
                telemetry={snapshot.telemetry}
                telemetryHistory={snapshot.telemetryHistory}
                onRefreshPorts={actions.refreshPorts}
                onConnectPorts={actions.connectPorts}
                onDisconnectPorts={actions.disconnectPorts}
                onSaveConfig={actions.updateConfig}
              />
            </div>
          ) : null}

          {activeTab === "replay" ? (
            <div
              id="panel-replay"
              role="tabpanel"
              aria-labelledby="tab-replay"
              className="single-view"
            >
              <ReplayPanel
                mode={snapshot.mode}
                busy={busy}
                appError={error}
                config={snapshot.config}
                onImportReplay={actions.importReplay}
                onGetReplayData={actions.getReplayData}
              />
            </div>
          ) : null}

          {activeTab === "events" ? (
            <div
              id="panel-events"
              role="tabpanel"
              aria-labelledby="tab-events"
              className="single-view"
            >
              <FaultPanel
                faults={snapshot.faults}
                appError={error}
                showClear={false}
              />
            </div>
          ) : null}
        </div>

        {activeTab !== "events" ? (
          <div className="event-strip">
            <FaultPanel
              faults={snapshot.faults}
              appError={error}
              busy={busy}
              onClear={actions.clearEvents}
              maxItems={2}
              showClear
            />
          </div>
        ) : null}
      </section>
    </main>
  );
}
