import type { ModeCommand, PortConnectionPhase, StandMode } from "@shared/types";

const modePalette: Record<StandMode, { label: string; color: string }> = {
  SAFE: { label: "SAFE", color: "#30d158" },
  MANUAL: { label: "MANUAL", color: "#5e5ce6" },
  ARM: { label: "ARM", color: "#ff9f0a" },
  AUTOSEQ_RUNNING: { label: "AUTOSEQ", color: "#ff453a" },
  ABORTED_SAFE: { label: "ABORTED SAFE", color: "#ff453a" }
};

interface ModePanelProps {
  mode: StandMode;
  abortActive: boolean;
  busy: boolean;
  connected: boolean;
  connectionPhase: PortConnectionPhase;
  onSetMode: (mode: ModeCommand) => Promise<void>;
  onAbort: () => Promise<void>;
  onClearAbort: () => Promise<void>;
  onStartAutoseq: () => Promise<void>;
  onStopAutoseq: () => Promise<void>;
  autoseqRunning: boolean;
}

function connectionLabel(phase: PortConnectionPhase): string {
  switch (phase) {
    case "OPENING":
      return "Opening serial link";
    case "VALIDATING":
      return "Validating ECU session";
    case "READY":
      return "Manual commands";
    case "ERROR":
      return "Link error";
    case "DISCONNECTED":
    default:
      return "Disconnected";
  }
}

export function ModePanel(props: ModePanelProps): JSX.Element {
  const palette = modePalette[props.mode];
  const controlsDisabled = !props.connected || props.busy;

  return (
    <div className="mode-stack">
      <section
        className="panel mode-state-panel"
        style={{
          borderColor: `${palette.color}88`,
          boxShadow: `inset 0 0 0 1px ${palette.color}33`
        }}
      >
        <div className="section-title-row">
          <h2>State</h2>
          <p>{props.abortActive ? "Abort ACTIVE" : "Abort clear"}</p>
        </div>
        <div
          className="mode-bar-state mode-state-highlight"
          style={{
            borderColor: `${palette.color}aa`,
            backgroundColor: `${palette.color}26`
          }}
        >
          <span className="mode-indicator" style={{ backgroundColor: palette.color, color: palette.color }} />
          <p className="mode-bar-label">{palette.label}</p>
        </div>
      </section>

      <section className={`panel mode-controls-panel ${controlsDisabled ? "disabled" : ""}`}>
        <div className="section-title-row">
          <h2>Mode Controls</h2>
          <p>{connectionLabel(props.connectionPhase)}</p>
        </div>
        <div className="mode-actions">
          {(["SAFE", "MANUAL", "ARM"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`mode-btn ${props.mode === mode ? "active" : ""}`}
              disabled={controlsDisabled || props.autoseqRunning}
              onClick={() => void props.onSetMode(mode)}
            >
              {mode}
            </button>
          ))}

          {!props.autoseqRunning ? (
            <button
              type="button"
              className="mode-btn autoseq-btn mode-wide-btn"
              disabled={controlsDisabled || props.mode !== "ARM"}
              onClick={() => void props.onStartAutoseq()}
            >
              START AUTOSEQ
            </button>
          ) : (
            <button
              type="button"
              className="mode-btn autoseq-stop mode-wide-btn"
              disabled={controlsDisabled}
              onClick={() => void props.onStopAutoseq()}
            >
              STOP AUTOSEQ
            </button>
          )}

          <button type="button" className="mode-btn abort" disabled={controlsDisabled} onClick={() => void props.onAbort()}>
            ABORT TO SAFE
          </button>

          <button
            type="button"
            className="mode-btn clear"
            disabled={controlsDisabled || !props.abortActive}
            onClick={() => void props.onClearAbort()}
          >
            CLEAR ABORT
          </button>
        </div>
      </section>
    </div>
  );
}
