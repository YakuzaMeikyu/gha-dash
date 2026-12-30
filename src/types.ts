export interface AutoscalePoolConfig {
  repo: string;
  label: string;
  enabled: boolean;
  min: number;
  max: number;
  idleTimeoutSeconds: number;
  scaleCommand: string;
}

export interface AutoscaleConfig {
  enabled: boolean;
  intervalSeconds: number;
  pools: AutoscalePoolConfig[];
}

export const defaultAutoscaleConfig: AutoscaleConfig = {
  enabled: false,
  intervalSeconds: 30,
  pools: [],
};

export const AUTOSCALE_MIN_INTERVAL_SECONDS = 10;
export const AUTOSCALE_MAX_INTERVAL_SECONDS = 3600;
export const SCALE_UP_COOLDOWN_MS = 60_000;
export const SCALE_DOWN_COOLDOWN_MS = 15_000;

export type ScaleAction = "scale-up" | "scale-down" | "prune" | "hold";

export interface AutoscalePoolStatus {
  repo: string;
  label: string;
  enabled: boolean;
  min: number;
  max: number;
  idleTimeoutSeconds: number;
  target: number;
  online: number;
  idle: number;
  busy: number;
  offline: number;
  total: number;
  queued: number;
  running: number;
  action: ScaleAction;
  reason: string;
  error: string | null;
  lastActionAt: string | null;
  lastAction: ScaleAction | null;
  lastTarget: number | null;
  lastCommandOk: boolean | null;
}

export interface AutoscaleStatus {
  enabled: boolean;
  intervalSeconds: number;
  running: boolean;
  checkedAt: string | null;
  error: string | null;
  pools: AutoscalePoolStatus[];
}

export interface AppConfig {
  repos: string[];
  availableRepos: string[];
  branches: Record<string, string>;
  hiddenWorkflows: string[];
  workflowDurations: Record<string, number[]>;
  refreshInterval: number;
  rateLimitFloor: number;
  rateBudgetPct: number;
  port: number;
  autoscale: AutoscaleConfig;
  instanceId: string;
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
  autoscale: defaultAutoscaleConfig,
  instanceId: "",
};

export interface WorkflowRun {
  runId: number;
  runNumber: number;
  workflowId: number;
  workflowName: string;
  repo: string;
  status: RunStatus;
  conclusion: RunConclusion | null;
  branch: string;
  commitSha: string;
  commitMessage: string;
  duration: number;
  createdAt: string;
  htmlUrl: string;
  workflowPath: string;
  startedAt: string;
  event: string;
  actor: string | null;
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
  fetchedAt: number;
  error: string | null;
}

export interface DispatchInput {
  name: string;
  type: "string" | "choice" | "boolean" | "environment";
  description: string;
  required: boolean;
  default: string;
  options: string[];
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
  duration: number | null;
}

export interface WorkflowJob {
  id: number;
  runId: number;
  name: string;
  status: RunStatus;
  conclusion: RunConclusion | null;
  startedAt: string | null;
  completedAt: string | null;
  duration: number | null;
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
  status: string;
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
export const RUNNER_INSTANCE_LABEL_PREFIX = "gha-dash-instance-";
export const RUNNER_INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;

export function runnerInstanceLabel(instanceId: string): string {
  return `${RUNNER_INSTANCE_LABEL_PREFIX}${instanceId.trim().toLowerCase()}`;
}

export function isRunnerInstanceLabel(label: string): boolean {
  return label.toLowerCase().startsWith(RUNNER_INSTANCE_LABEL_PREFIX);
}

export function runnerBelongsToInstance(
  labels: string[],
  instanceId: string,
): boolean {
  const id = instanceId.trim().toLowerCase();
  if (!id) return true;
  const label = runnerInstanceLabel(id);
  return labels.some((entry) => entry.toLowerCase() === label);
}

export function poolLabels(labels: string[]): string[] {
  const custom = labels.filter((label) => {
    const normalized = label.toLowerCase();
    return (
      !GENERIC_RUNNER_LABELS.has(normalized) && !isRunnerInstanceLabel(label)
    );
  });
  return custom.length > 0 ? custom : [DEFAULT_RUNNER_POOL];
}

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

export function displayStatus(run: WorkflowRun): string {
  if (run.status === "completed" && run.conclusion) {
    return run.conclusion;
  }
  return run.status;
}

export function formatStatusLabel(status: string): string {
  if (status === "in_progress") return "Running";
  const label = status.split("_").filter(Boolean).join(" ");
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "";
}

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

export function runIdFromHtmlUrl(htmlUrl: string | null | undefined): number {
  const match = /\/actions\/runs\/(\d+)(?:[/?#]|$)/.exec(htmlUrl ?? "");
  if (!match) return 0;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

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

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);

  if (h > 0) return `${h}h ${m % 60}m ${s % 60}s`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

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
