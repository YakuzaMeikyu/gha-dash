export interface AppConfig {
  repos: string[]; // "owner/repo" format; empty = show all
  availableRepos: string[]; // full set discovered from GitHub
  branches: Record<string, string>; // "owner/repo" → default branch name
  hiddenWorkflows: string[]; // hide workflows whose name contains any of these (case-insensitive)
  workflowDurations: Record<string, number[]>; // workflowPath → last N completed durations (ms)
  refreshInterval: number; // seconds, default 300
  rateLimitFloor: number; // stop refreshing below this many remaining calls
  rateBudgetPct: number; // use at most this % of remaining rate limit per cycle
  port: number; // default 3131
}

export const defaultConfig: AppConfig = {
  repos: [],
  availableRepos: [],
  branches: {},
  hiddenWorkflows: ["dependabot"],
  workflowDurations: {},
  refreshInterval: 3600,
  rateLimitFloor: 500,
  rateBudgetPct: 50,
  port: 3131,
};

export interface WorkflowRun {
  runId: number;
  runNumber: number;
  workflowId: number;
  workflowName: string;
  repo: string; // "owner/repo"
  status: RunStatus;
  conclusion: RunConclusion | null;
  branch: string;
  commitSha: string;
  commitMessage: string;
  duration: number; // milliseconds
  createdAt: string; // ISO 8601
  htmlUrl: string;
  workflowPath: string; // e.g. ".github/workflows/ci.yml"
  startedAt: string; // ISO 8601 — run_started_at ?? created_at
  event: string; // push, pull_request, workflow_dispatch, ...
  actor: string | null; // login of the user who triggered the run
}

export type RunStatus =
  "completed" | "in_progress" | "queued" | "waiting" | "pending" | "requested";
export type RunConclusion =
  | "success"
  | "failure"
  | "cancelled"
  | "skipped"
  | "timed_out"
  | "action_required"
  | "startup_failure"
  | "neutral"
  | "stale";

export interface CacheEntry<T> {
  data: T;
  fetchedAt: number; // Date.now()
  error: string | null; // last refresh error, if any
}

export interface DispatchInput {
  name: string;
  type: "string" | "choice" | "boolean" | "environment";
  description: string;
  required: boolean;
  default: string;
  options: string[]; // for choice type
}

export interface WorkflowDispatchInfo {
  workflowId: number;
  workflowName: string;
  inputs: DispatchInput[];
}

export interface WorkflowJobStep {
  number: number;
  name: string;
  status: RunStatus;
  conclusion: RunConclusion | null;
  startedAt: string | null;
  completedAt: string | null;
  duration: number | null; // milliseconds
}

export interface WorkflowJob {
  id: number;
  runId: number;
  name: string;
  status: RunStatus;
  conclusion: RunConclusion | null;
  startedAt: string | null;
  completedAt: string | null;
  duration: number | null; // milliseconds
  runnerName: string | null;
  runnerGroupName: string | null;
  labels: string[];
  steps: WorkflowJobStep[];
  htmlUrl: string;
}

export interface WorkflowRunDetail {
  run: WorkflowRun;
  runAttempt: number;
  runStartedAt: string | null;
  updatedAt: string;
  jobs: WorkflowJob[];
}

export interface RunnerInfo {
  id: number;
  name: string;
  os: string;
  status: string; // online | offline
  busy: boolean;
  ephemeral: boolean;
  version: string | null;
  labels: string[];
}

export interface RunnerPool {
  label: string;
  total: number;
  idle: number;
  busy: number;
  offline: number;
  runners: RunnerInfo[];
}

export interface RunnersSummary {
  total: number;
  idle: number;
  busy: number;
  offline: number;
}

export interface RepoRunners {
  repo: string;
  runners: RunnerInfo[];
  pools: RunnerPool[];
  summary: RunnersSummary;
  error: string | null;
}

export interface RunnersResponse {
  repos: RepoRunners[];
  checkedAt: string;
}

export interface JobLog {
  log: string;
  truncated: boolean;
  bytes: number;
}

export const GENERIC_RUNNER_LABELS = new Set([
  "self-hosted",
  "linux",
  "windows",
  "macos",
  "x64",
  "x86",
  "arm",
  "arm64",
  "amd64",
  "aarch64",
]);

export const DEFAULT_RUNNER_POOL = "default";

/** Labels that identify a pool, dropping GitHub's built-in OS/arch labels. */
export function poolLabels(labels: string[]): string[] {
  const custom = labels.filter(
    (label) => !GENERIC_RUNNER_LABELS.has(label.toLowerCase()),
  );
  return custom.length > 0 ? custom : [DEFAULT_RUNNER_POOL];
}

/**
 * Group runners by their custom labels so each elastic runner pool (for
 * example `ci-checks`) shows its own capacity.
 */
export function groupRunnersIntoPools(runners: RunnerInfo[]): {
  pools: RunnerPool[];
  summary: RunnersSummary;
} {
  const byLabel = new Map<string, RunnerInfo[]>();
  const summary: RunnersSummary = { total: 0, idle: 0, busy: 0, offline: 0 };
  const order: string[] = [];

  for (const runner of runners) {
    summary.total++;
    if (runner.status !== "online") summary.offline++;
    else if (runner.busy) summary.busy++;
    else summary.idle++;

    for (const label of poolLabels(runner.labels)) {
      const key = label.toLowerCase();
      if (!byLabel.has(key)) {
        byLabel.set(key, []);
        order.push(key);
      }
      byLabel.get(key)!.push(runner);
    }
  }

  const displayName = new Map<string, string>();
  for (const key of order) {
    for (const runner of byLabel.get(key)!) {
      for (const label of runner.labels) {
        if (label.toLowerCase() === key) {
          displayName.set(key, label);
        }
      }
    }
    if (!displayName.has(key)) displayName.set(key, key);
  }

  const pools = order
    .map((key) => {
      const members = byLabel.get(key)!;
      const pool: RunnerPool = {
        label:
          key === DEFAULT_RUNNER_POOL
            ? DEFAULT_RUNNER_POOL
            : displayName.get(key)!,
        total: members.length,
        idle: 0,
        busy: 0,
        offline: 0,
        runners: members,
      };
      for (const runner of members) {
        if (runner.status !== "online") pool.offline++;
        else if (runner.busy) pool.busy++;
        else pool.idle++;
      }
      return pool;
    })
    .sort((a, b) => a.label.localeCompare(b.label));

  return { pools, summary };
}

/** Effective status for display: merges status + conclusion */
export function displayStatus(run: WorkflowRun): string {
  if (run.status === "completed" && run.conclusion) {
    return run.conclusion;
  }
  return run.status;
}

/** Readable label for a status token ("in_progress" → "Running") */
export function formatStatusLabel(status: string): string {
  if (status === "in_progress") return "Running";
  const label = status.split("_").filter(Boolean).join(" ");
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "";
}

/**
 * Resolve an active run's status from the jobs GitHub reports for it. A run is
 * running only while at least one job is in progress; while every unfinished
 * job waits for a runner the run is queued. Completed runs and runs without
 * job statuses keep the status supplied by GitHub.
 */
export function resolveRunStatus(
  current: RunStatus,
  jobStatuses: string[],
): RunStatus {
  if (current === "completed" || jobStatuses.length === 0) return current;
  if (jobStatuses.includes("in_progress")) return "in_progress";
  if (
    current === "waiting" ||
    current === "pending" ||
    current === "requested"
  ) {
    return current;
  }
  if (jobStatuses.includes("waiting")) return "waiting";
  if (
    jobStatuses.some(
      (status) =>
        status === "queued" || status === "pending" || status === "requested",
    )
  ) {
    return "queued";
  }
  return current;
}

/** Extract the numeric run id from a GitHub run HTML URL. */
export function runIdFromHtmlUrl(htmlUrl: string | null | undefined): number {
  const match = /\/actions\/runs\/(\d+)(?:[/?#]|$)/.exec(htmlUrl ?? "");
  if (!match) return 0;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * Fill fields added after a cache was written, so runs cached by an older
 * version still link to their local detail page and keep stable keys.
 */
export function normalizeCachedRun(run: WorkflowRun): WorkflowRun {
  const raw = run as Partial<WorkflowRun>;
  const runId =
    typeof raw.runId === "number" && raw.runId > 0
      ? raw.runId
      : runIdFromHtmlUrl(run.htmlUrl);
  const runNumber = typeof raw.runNumber === "number" ? raw.runNumber : 0;
  const event = typeof raw.event === "string" ? raw.event : "unknown";
  const actor = raw.actor === undefined ? null : raw.actor;
  if (
    runId === raw.runId &&
    runNumber === raw.runNumber &&
    event === raw.event &&
    actor === raw.actor
  ) {
    return run;
  }
  return { ...run, runId, runNumber, event, actor };
}

/** Format duration with smart unit selection */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);

  if (h > 0) return `${h}h ${m % 60}m ${s % 60}s`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

/** Format a date as relative time ("3m ago", "2h ago", "5d ago") */
export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const s = Math.floor(diff / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);

  if (d > 0) return `${d}d ago`;
  if (h > 0) return `${h}h ago`;
  if (m > 0) return `${m}m ago`;
  return `${s}s ago`;
}
