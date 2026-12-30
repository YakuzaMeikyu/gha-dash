import type { WorkflowRun } from "../types.js";

export const ACTIVE_STATUSES = new Set([
  "queued",
  "in_progress",
  "waiting",
  "pending",
  "requested",
]);
export const MIN_REFRESH_INTERVAL_MS = 15_000;
export const DEFAULT_EXPECTED_DURATION_MS = 300_000;
export const MAX_DURATION_SAMPLES = 5;

export interface AdaptiveRefreshResult {
  delayMs: number;

  activeRepos: string[];
}

export function computeNextRefresh(
  cachedRuns: Iterable<[string, WorkflowRun[]]>,
  workflowDurations: Record<string, number[]>,
  configuredIntervalMs: number,
  now: number = Date.now(),
): AdaptiveRefreshResult {
  let earliestTimeUntilDone = Infinity;
  const activeRepoSet = new Set<string>();

  for (const [repo, runs] of cachedRuns) {
    for (const run of runs) {
      if (!ACTIVE_STATUSES.has(run.status)) continue;

      activeRepoSet.add(repo);

      const history = workflowDurations[run.workflowPath];
      const expectedDuration =
        median(history ?? []) ?? DEFAULT_EXPECTED_DURATION_MS;
      const startedAtMs = new Date(run.startedAt).getTime();
      const expectedDone = startedAtMs + expectedDuration;
      const timeUntilDone = expectedDone - now;

      earliestTimeUntilDone = Math.min(earliestTimeUntilDone, timeUntilDone);
    }
  }

  if (activeRepoSet.size === 0) {
    return { delayMs: configuredIntervalMs, activeRepos: [] };
  }

  const delayMs = Math.max(
    MIN_REFRESH_INTERVAL_MS,
    Math.min(earliestTimeUntilDone, configuredIntervalMs),
  );
  return { delayMs, activeRepos: [...activeRepoSet] };
}

export function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function updateDurationHistory(
  current: Record<string, number[]>,
  completedRuns: WorkflowRun[],
): Record<string, number[]> | null {
  let changed = false;
  const result = { ...current };

  for (const run of completedRuns) {
    if (run.status !== "completed" || run.duration <= 0) continue;

    const key = run.workflowPath;
    const existing = result[key] ?? [];

    if (existing.length > 0 && existing[existing.length - 1] === run.duration)
      continue;

    const updated = [...existing, run.duration];
    if (updated.length > MAX_DURATION_SAMPLES) {
      updated.splice(0, updated.length - MAX_DURATION_SAMPLES);
    }
    result[key] = updated;
    changed = true;
  }

  return changed ? result : null;
}
