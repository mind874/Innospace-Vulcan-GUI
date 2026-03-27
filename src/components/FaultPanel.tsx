import type { FaultEvent } from "@shared/types";

interface FaultPanelProps {
  faults: FaultEvent[];
  appError: string;
  busy?: boolean;
  onClear?: () => Promise<void>;
  maxItems?: number;
  showClear?: boolean;
}

export function FaultPanel(props: FaultPanelProps): JSX.Element {
  const ordered = [...props.faults].reverse();
  const visible = typeof props.maxItems === "number" ? ordered.slice(0, props.maxItems) : ordered;
  const showClearButton = props.showClear ?? Boolean(props.onClear);

  return (
    <section className="panel fault-panel">
      <div className="section-title-row">
        <h2>Events</h2>
        <div className="events-head-right">
          <p>Newest first</p>
          {showClearButton ? (
            <button
              className="events-clear-btn"
              disabled={props.busy || ordered.length === 0}
              onClick={() => void props.onClear?.()}
            >
              Clear Events
            </button>
          ) : null}
        </div>
      </div>

      {props.appError ? <p className="app-error">{props.appError}</p> : null}

      <div className="fault-list">
        {visible.length === 0 ? <p className="muted">No events yet</p> : null}
        {visible.map((fault, index) => (
          <div key={`${fault.timestampMs}_${index}`} className={`fault-item ${fault.level.toLowerCase()}`}>
            <span>{new Date(fault.timestampMs).toLocaleTimeString()}</span>
            <strong>{fault.level}</strong>
            <span>{fault.source}</span>
            <p>{fault.message}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
