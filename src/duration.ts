import type { DurationState, RunSnapshot } from "./contracts.js";

const UNITS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export function parseDuration(text: string): number {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i.exec(text.trim());
  if (!match) throw new TypeError("duration must be a positive finite number with ms, s, m, h, or d unit");
  const amount = Number(match[1]);
  const unit = UNITS[match[2]!.toLowerCase()];
  const millis = amount * unit!;
  if (!Number.isFinite(millis) || millis <= 0 || millis > Number.MAX_SAFE_INTEGER) {
    throw new RangeError("duration is outside the supported positive finite range");
  }
  return Math.ceil(millis);
}

export function createDurationState(snapshot: RunSnapshot, nowMs: number): DurationState {
  return {
    remainingActiveMs: snapshot.duration.kind === "finite" ? snapshot.duration.durationMs : null,
    lastCheckpointAtMs: nowMs,
    totalObservedDowntimeMs: 0,
    downtimeEstimateIsConservative: true,
  };
}

export function checkpointDuration(state: DurationState, nowMs: number): DurationState {
  if (!Number.isFinite(nowMs)) throw new RangeError("checkpoint time must be finite");
  if (nowMs < state.lastCheckpointAtMs) return { ...state, clockRollbackDetected: true };
  const elapsed = nowMs - state.lastCheckpointAtMs;
  return {
    ...state,
    remainingActiveMs: state.remainingActiveMs === null
      ? null
      : Math.max(0, state.remainingActiveMs - elapsed),
    lastCheckpointAtMs: nowMs,
  };
}

export function resumeDuration(state: DurationState, nowMs: number): DurationState {
  if (!Number.isFinite(nowMs)) throw new RangeError("resume time must be finite");
  if (nowMs < state.lastCheckpointAtMs) {
    return {
      ...state,
      totalObservedDowntimeMs: state.totalObservedDowntimeMs + 1,
      clockRollbackDetected: true,
    };
  }
  return {
    ...state,
    lastCheckpointAtMs: nowMs,
    totalObservedDowntimeMs: state.totalObservedDowntimeMs + nowMs - state.lastCheckpointAtMs,
  };
}
