import type { AutoseqAction, AutosequenceWindow, LogicalOutputConfig } from "./types";

export interface LegacyAutosequenceStep {
  id: string;
  name: string;
  delayMs: number;
  actions: AutoseqAction[];
}

export interface AutosequenceWindowConflict {
  outputId: string;
  firstIndex: number;
  secondIndex: number;
}

export interface CompiledAutosequenceEventAction {
  outputId: string;
  active: boolean;
}

export interface CompiledAutosequenceEvent {
  id: string;
  name: string;
  atMs: number;
  actions: CompiledAutosequenceEventAction[];
}

export function autosequenceWindowEndMs(window: AutosequenceWindow): number {
  return window.startAtMs + window.durationMs;
}

function isActivationAction(action: AutoseqAction): boolean {
  return action.kind === "SET_VALVE_POSITION" ? action.open : action.energized;
}

function makeWindowName(step: LegacyAutosequenceStep, output: LogicalOutputConfig | undefined): string {
  if (!output) return step.name;
  if (step.actions.length <= 1) return step.name;
  return `${step.name} · ${output.name}`;
}

export function convertLegacyAutosequenceStepsToWindows(
  steps: LegacyAutosequenceStep[],
  outputs: LogicalOutputConfig[]
): AutosequenceWindow[] {
  const outputById = new Map(outputs.map((output) => [output.id, output]));
  const activeStarts = new Map<string, { startAtMs: number; name: string; sourceId: string }>();
  const windows: AutosequenceWindow[] = [];
  let cursorMs = 0;

  for (const step of steps) {
    cursorMs += Math.max(0, step.delayMs);
    for (const action of step.actions) {
      const output = outputById.get(action.outputId);
      const windowName = makeWindowName(step, output);
      if (isActivationAction(action)) {
        if (!activeStarts.has(action.outputId)) {
          activeStarts.set(action.outputId, {
            startAtMs: cursorMs,
            name: windowName,
            sourceId: step.id
          });
        }
        continue;
      }

      const activeStart = activeStarts.get(action.outputId);
      if (!activeStart) continue;

      windows.push({
        id: `${activeStart.sourceId}_${action.outputId}`,
        name: activeStart.name,
        outputId: action.outputId,
        startAtMs: activeStart.startAtMs,
        durationMs: Math.max(1, cursorMs - activeStart.startAtMs)
      });
      activeStarts.delete(action.outputId);
    }
  }

  for (const [outputId, activeStart] of activeStarts.entries()) {
    windows.push({
      id: `${activeStart.sourceId}_${outputId}`,
      name: activeStart.name,
      outputId,
      startAtMs: activeStart.startAtMs,
      durationMs: Math.max(1, cursorMs - activeStart.startAtMs)
    });
  }

  return [...windows].sort(
    (left, right) =>
      left.startAtMs - right.startAtMs ||
      autosequenceWindowEndMs(left) - autosequenceWindowEndMs(right) ||
      left.outputId.localeCompare(right.outputId)
  );
}

export function findAutosequenceWindowConflicts(
  windows: AutosequenceWindow[]
): AutosequenceWindowConflict[] {
  const indexed = windows
    .map((window, index) => ({ window, index }))
    .sort(
      (left, right) =>
        left.window.outputId.localeCompare(right.window.outputId) ||
        left.window.startAtMs - right.window.startAtMs ||
        autosequenceWindowEndMs(left.window) - autosequenceWindowEndMs(right.window)
    );

  const conflicts: AutosequenceWindowConflict[] = [];
  for (let index = 1; index < indexed.length; index += 1) {
    const previous = indexed[index - 1];
    const current = indexed[index];
    if (!previous || !current) continue;
    if (previous.window.outputId !== current.window.outputId) continue;
    if (current.window.startAtMs < autosequenceWindowEndMs(previous.window)) {
      conflicts.push({
        outputId: current.window.outputId,
        firstIndex: previous.index,
        secondIndex: current.index
      });
    }
  }
  return conflicts;
}

export function getAutosequenceActionLabel(output: LogicalOutputConfig | undefined, active: boolean): string {
  const outputName = output?.name ?? "Output";
  if (output?.kind === "VALVE") {
    return active ? `Open ${outputName}` : `Close ${outputName}`;
  }
  return active ? `Energize ${outputName}` : `De-energize ${outputName}`;
}

export function getAutosequenceTotalDurationMs(windows: AutosequenceWindow[]): number {
  return windows.reduce((max, window) => Math.max(max, autosequenceWindowEndMs(window)), 0);
}

export function compileAutosequenceWindows(
  windows: AutosequenceWindow[],
  outputs: LogicalOutputConfig[]
): CompiledAutosequenceEvent[] {
  const outputById = new Map(outputs.map((output) => [output.id, output]));
  const windowsByOutput = new Map<string, AutosequenceWindow[]>();
  const addEventAction = (map: Map<number, CompiledAutosequenceEventAction[]>, atMs: number, action: CompiledAutosequenceEventAction) => {
    const existing = map.get(atMs);
    if (existing) {
      existing.push(action);
      return;
    }
    map.set(atMs, [action]);
  };

  for (const window of windows) {
    const existing = windowsByOutput.get(window.outputId);
    if (existing) {
      existing.push(window);
    } else {
      windowsByOutput.set(window.outputId, [window]);
    }
  }

  const actionsByTime = new Map<number, CompiledAutosequenceEventAction[]>();
  for (const [outputId, outputWindows] of windowsByOutput.entries()) {
    const sorted = [...outputWindows].sort(
      (left, right) =>
        left.startAtMs - right.startAtMs ||
        autosequenceWindowEndMs(left) - autosequenceWindowEndMs(right)
    );

    let intervalStartMs: number | null = null;
    let intervalEndMs: number | null = null;

    for (const window of sorted) {
      const windowEndMs = autosequenceWindowEndMs(window);
      if (intervalStartMs === null || intervalEndMs === null) {
        intervalStartMs = window.startAtMs;
        intervalEndMs = windowEndMs;
        continue;
      }
      if (window.startAtMs <= intervalEndMs) {
        intervalEndMs = Math.max(intervalEndMs, windowEndMs);
        continue;
      }

      addEventAction(actionsByTime, intervalStartMs, { outputId, active: true });
      addEventAction(actionsByTime, intervalEndMs, { outputId, active: false });
      intervalStartMs = window.startAtMs;
      intervalEndMs = windowEndMs;
    }

    if (intervalStartMs !== null && intervalEndMs !== null) {
      addEventAction(actionsByTime, intervalStartMs, { outputId, active: true });
      addEventAction(actionsByTime, intervalEndMs, { outputId, active: false });
    }
  }

  return [...actionsByTime.entries()]
    .sort(([leftAt], [rightAt]) => leftAt - rightAt)
    .map(([atMs, actions], index) => {
      const orderedActions = [...actions].sort((left, right) => left.outputId.localeCompare(right.outputId));
      const label = orderedActions
        .map((action) => getAutosequenceActionLabel(outputById.get(action.outputId), action.active))
        .join(", ");
      return {
        id: `evt_${index}_${atMs}`,
        name: `T+${atMs} ms · ${label}`,
        atMs,
        actions: orderedActions
      };
    });
}
