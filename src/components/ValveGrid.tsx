import type { LogicalOutputConfig, OutputRuntimeState, StandMode } from "@shared/types";

interface ValveGridProps {
  outputsConfig: LogicalOutputConfig[];
  outputsState: OutputRuntimeState[];
  mode: StandMode;
  manualAllowsCritical: boolean;
  autoseqRunning: boolean;
  busy: boolean;
  onSetValveOpen: (outputId: string, open: boolean) => Promise<void>;
  onSetCoilState: (outputId: string, energized: boolean) => Promise<void>;
}

const OUTPUT_DISPLAY_ORDER = ["press_2", "ch4_main", "press_1", "gox_main", "spark_power", "spare_8"] as const;

function canControlOutput(
  mode: StandMode,
  critical: boolean,
  manualAllowsCritical: boolean,
  autoseqRunning: boolean
): { allowed: boolean; reason: string } {
  if (autoseqRunning) return { allowed: false, reason: "Disabled while autosequence is running" };
  if (mode === "SAFE" || mode === "ABORTED_SAFE") return { allowed: false, reason: "Outputs locked in SAFE" };
  if (!critical) return { allowed: true, reason: "" };
  if (mode === "ARM" || mode === "AUTOSEQ_RUNNING") return { allowed: true, reason: "" };
  if (mode === "MANUAL" && manualAllowsCritical) return { allowed: true, reason: "" };
  return { allowed: false, reason: "Critical outputs require ARM/AUTOSEQ" };
}

export function ValveGrid(props: ValveGridProps): JSX.Element {
  const stateById = new Map(props.outputsState.map((item) => [item.outputId, item]));
  const configuredById = new Map(props.outputsConfig.map((output) => [output.id, output]));
  const orderedConfigured = OUTPUT_DISPLAY_ORDER
    .map((id) => configuredById.get(id))
    .filter((output): output is LogicalOutputConfig => Boolean(output));
  const orderedIds = new Set<string>(OUTPUT_DISPLAY_ORDER);
  const remainingConfigured = props.outputsConfig.filter((output) => !orderedIds.has(output.id));
  const displayOutputs = [...orderedConfigured, ...remainingConfigured];

  return (
    <section className="panel valve-panel">
      <div className="section-title-row">
        <h2>Outputs</h2>
        <p>6 channels, toggle ON/OFF</p>
      </div>
      <div className="valve-grid">
        {displayOutputs.map((output) => {
          const runtime = stateById.get(output.id);
          const status = canControlOutput(
            props.mode,
            output.critical,
            props.manualAllowsCritical,
            props.autoseqRunning
          );

          const physicalOpen = runtime?.physicalOpen;
          const openLabel =
            physicalOpen === null ? (runtime?.coilEnergized ? "ENERGIZED" : "DE-ENERGIZED") : physicalOpen ? "OPEN" : "CLOSED";

          const statusClass =
            physicalOpen === null
              ? runtime?.coilEnergized
                ? "status-neutral"
                : "status-off"
              : physicalOpen
                ? "status-open"
                : "status-closed";

          const coilOnActive = runtime?.coilEnergized === true;
          const valveOpenActive = physicalOpen === true;
          const stateIsOn = output.kind === "VALVE" ? valveOpenActive : coilOnActive;

          return (
            <article key={output.id} className="valve-card">
              <header>
                <h3>{output.name}</h3>
                <p>
                  CH{output.address.channel} · {output.kind}
                  {output.kind === "VALVE" ? ` ${output.valveType ?? "NC"}` : ""}
                </p>
              </header>

              <div className="card-status-row">
                <div className={`status-pill ${statusClass}`}>{openLabel}</div>
              </div>

              <div className="card-actions">
                <button
                  type="button"
                  className={`toggle-btn ${stateIsOn ? "toggle-on" : "toggle-off"}`}
                  disabled={props.busy || !status.allowed}
                  onClick={() => {
                    if (output.kind === "VALVE") {
                      void props.onSetValveOpen(output.id, !valveOpenActive);
                    } else {
                      void props.onSetCoilState(output.id, !coilOnActive);
                    }
                  }}
                  title={status.reason}
                >
                  {stateIsOn ? "TURN OFF" : "TURN ON"}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
