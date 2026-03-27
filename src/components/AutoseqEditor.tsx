import { useEffect, useMemo, useState } from "react";
import {
  autosequenceWindowEndMs,
  findAutosequenceWindowConflicts,
  getAutosequenceActionLabel,
  getAutosequenceTotalDurationMs
} from "@shared/autosequence";
import type { AutosequenceWindow, LogicalOutputConfig } from "@shared/types";

interface AutoseqEditorProps {
  outputs: LogicalOutputConfig[];
  template: AutosequenceWindow[];
  running: boolean;
  currentStepIndex: number;
  startedAtMs: number | null;
  message: string;
  busy: boolean;
  onSaveTemplate: (windows: AutosequenceWindow[]) => Promise<void>;
  onStart: (windows: AutosequenceWindow[]) => Promise<void>;
}

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function clampMs(value: string, fallback: number, min: number): number {
  return Math.max(min, Number.parseInt(value, 10) || fallback);
}

function createWindow(output: LogicalOutputConfig | undefined, startAtMs = 0): AutosequenceWindow {
  return {
    id: makeId("window"),
    name: output?.name ?? "Activation",
    outputId: output?.id ?? "",
    startAtMs,
    durationMs: 1000
  };
}

function formatMs(value: number): string {
  return `${Math.round(value)} ms`;
}

export function AutoseqEditor(props: AutoseqEditorProps): JSX.Element {
  const [windows, setWindows] = useState<AutosequenceWindow[]>(props.template);
  const [dirty, setDirty] = useState(false);
  const [tickMs, setTickMs] = useState(Date.now());

  useEffect(() => {
    setWindows(props.template);
    setDirty(false);
  }, [props.template]);

  useEffect(() => {
    if (!props.running) return undefined;
    const timer = window.setInterval(() => setTickMs(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [props.running]);

  const outputById = useMemo(() => new Map(props.outputs.map((output) => [output.id, output])), [props.outputs]);
  const windowsWithIndex = useMemo(
    () =>
      windows.map((window, index) => ({
        window,
        index
      })),
    [windows]
  );
  const orderedWindows = useMemo(
    () =>
      [...windowsWithIndex].sort(
        (left, right) =>
          left.window.startAtMs - right.window.startAtMs ||
          autosequenceWindowEndMs(left.window) - autosequenceWindowEndMs(right.window) ||
          left.window.name.localeCompare(right.window.name)
      ),
    [windowsWithIndex]
  );
  const conflictIds = useMemo(() => {
    const conflicts = findAutosequenceWindowConflicts(windows);
    return new Set(
      conflicts.flatMap((conflict) => {
        const ids: string[] = [];
        const first = windows[conflict.firstIndex];
        const second = windows[conflict.secondIndex];
        if (first) ids.push(first.id);
        if (second) ids.push(second.id);
        return ids;
      })
    );
  }, [windows]);
  const totalDurationMs = Math.max(1000, getAutosequenceTotalDurationMs(windows));
  const elapsedMs =
    props.running && props.startedAtMs !== null ? Math.max(0, tickMs - props.startedAtMs) : null;
  const cursorPercent =
    elapsedMs === null ? null : Math.min(100, (elapsedMs / totalDurationMs) * 100);
  const scaleMarks = [0, 0.25, 0.5, 0.75, 1];

  const updateWindow = (index: number, next: AutosequenceWindow) => {
    setWindows((prev) => prev.map((window, currentIndex) => (currentIndex === index ? next : window)));
    setDirty(true);
  };

  const removeWindow = (index: number) => {
    setWindows((prev) => prev.filter((_, currentIndex) => currentIndex !== index));
    setDirty(true);
  };

  const addWindow = () => {
    setWindows((prev) => [...prev, createWindow(props.outputs[0], getAutosequenceTotalDurationMs(prev))]);
    setDirty(true);
  };

  const hasConflicts = conflictIds.size > 0;
  const canPersist = windows.length > 0 && !hasConflicts;

  return (
    <section className="panel autoseq-panel">
      <div className="section-title-row autoseq-title-row">
        <h2>Autosequence Timeline</h2>
        <span className={`autoseq-run-pill ${props.running ? "running" : "idle"}`}>
          {props.running ? `RUNNING · EVENT ${props.currentStepIndex + 1}` : "IDLE"}
        </span>
      </div>

      <div className="autoseq-status-row">
        <span className="muted">Message: {props.message || (props.running ? "Running" : "Idle")}</span>
        <span className="muted">Windows: {windows.length}</span>
        <span className="muted">Total duration: {formatMs(totalDurationMs)}</span>
        {elapsedMs !== null ? <span className="muted">Cursor: {formatMs(elapsedMs)}</span> : null}
      </div>

      <div className="autoseq-actions">
        <button disabled={props.busy || !dirty || !canPersist} onClick={() => void props.onSaveTemplate(windows)}>
          Save Template
        </button>
        <button disabled={props.busy || props.running || !canPersist} onClick={() => void props.onStart(windows)}>
          Run Edited Sequence
        </button>
        <button disabled={props.busy || props.outputs.length === 0} onClick={addWindow}>
          Add Activation
        </button>
      </div>

      {hasConflicts ? (
        <p className="app-error">
          Autosequence has overlapping windows on the same output. Adjust the start or duration before saving.
        </p>
      ) : null}

      <div className="autoseq-layout-grid">
        <div className="autoseq-editor-pane">
          <div className="autoseq-window-head" aria-hidden="true">
            <span>Output</span>
            <span>Name</span>
            <span>Start</span>
            <span>Duration</span>
            <span>Action</span>
            <span />
          </div>

          <div className="autoseq-window-list">
            {orderedWindows.length === 0 ? (
              <div className="autoseq-empty muted">No activations yet. Add one to build a sequence.</div>
            ) : null}

            {orderedWindows.map(({ window, index }) => {
              const output = outputById.get(window.outputId);
              const barLeftPercent = (window.startAtMs / totalDurationMs) * 100;
              const barWidthPercent = Math.max(2.5, (window.durationMs / totalDurationMs) * 100);

              return (
                <div
                  key={window.id}
                  className={`autoseq-window-row ${conflictIds.has(window.id) ? "conflict" : ""}`}
                >
                  <select
                    value={window.outputId}
                    onChange={(event) => {
                      const outputId = event.target.value;
                      const nextOutput = outputById.get(outputId);
                      updateWindow(index, {
                        ...window,
                        outputId,
                        name: window.name.trim().length > 0 ? window.name : nextOutput?.name ?? "Activation"
                      });
                    }}
                    disabled={props.busy}
                  >
                    {props.outputs.map((outputOption) => (
                      <option key={outputOption.id} value={outputOption.id}>
                        {outputOption.name} · CH{outputOption.address.channel}
                      </option>
                    ))}
                  </select>

                  <input
                    value={window.name}
                    onChange={(event) => updateWindow(index, { ...window, name: event.target.value })}
                    disabled={props.busy}
                  />

                  <input
                    type="number"
                    min={0}
                    step={10}
                    value={window.startAtMs}
                    onChange={(event) =>
                      updateWindow(index, {
                        ...window,
                        startAtMs: clampMs(event.target.value, window.startAtMs, 0)
                      })
                    }
                    disabled={props.busy}
                  />

                  <input
                    type="number"
                    min={1}
                    step={10}
                    value={window.durationMs}
                    onChange={(event) =>
                      updateWindow(index, {
                        ...window,
                        durationMs: clampMs(event.target.value, window.durationMs, 1)
                      })
                    }
                    disabled={props.busy}
                  />

                  <span className="autoseq-window-action-pill">
                    {getAutosequenceActionLabel(output, true)}
                  </span>

                  <button
                    className="action-remove-btn"
                    disabled={props.busy}
                    onClick={() => removeWindow(index)}
                  >
                    Delete
                  </button>

                  <div className="autoseq-window-inline-bar" aria-hidden="true">
                    <div
                      className={`autoseq-window-bar ${conflictIds.has(window.id) ? "conflict" : ""}`}
                      style={{
                        left: `${barLeftPercent}%`,
                        width: `${barWidthPercent}%`
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="autoseq-timeline-pane">
          <div className="autoseq-timeline-card">
            <div className="autoseq-timeline-ruler">
              {scaleMarks.map((mark) => (
                <div
                  key={mark}
                  className="autoseq-ruler-mark"
                  style={{ left: `${mark * 100}%` }}
                >
                  <span>{formatMs(totalDurationMs * mark)}</span>
                </div>
              ))}
            </div>

            <div className="autoseq-timeline-lanes">
              {props.outputs.map((output) => {
                const outputWindows = orderedWindows.filter(({ window }) => window.outputId === output.id);
                return (
                  <div key={output.id} className="autoseq-timeline-lane">
                    <div className="autoseq-timeline-lane-label">
                      <strong>{output.name}</strong>
                      <span>CH{output.address.channel}</span>
                    </div>
                    <div className="autoseq-timeline-lane-track">
                      {cursorPercent !== null ? (
                        <div
                          className="autoseq-live-cursor"
                          style={{ left: `${cursorPercent}%` }}
                        />
                      ) : null}
                      {outputWindows.map(({ window }) => (
                        <div
                          key={window.id}
                          className={`autoseq-window-bar timeline ${conflictIds.has(window.id) ? "conflict" : ""}`}
                          style={{
                            left: `${(window.startAtMs / totalDurationMs) * 100}%`,
                            width: `${Math.max(2.5, (window.durationMs / totalDurationMs) * 100)}%`
                          }}
                          title={`${window.name}: ${formatMs(window.startAtMs)} for ${formatMs(window.durationMs)}`}
                        >
                          <span>{window.name}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <p className="muted autoseq-timeline-note">
            Each bar is an activation window from T+0. Outside the bars, outputs return to their safe state.
          </p>
        </div>
      </div>
    </section>
  );
}
