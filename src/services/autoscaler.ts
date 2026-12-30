import { spawn } from "node:child_process";
import {
  AUTOSCALE_MAX_INTERVAL_SECONDS,
  AUTOSCALE_MIN_INTERVAL_SECONDS,
  poolLabels,
  runnerBelongsToInstance,
  runnerInstanceLabel,
  type AutoscaleConfig,
  type AutoscalePoolConfig,
  type RunnerPool,
  type ScaleAction,
} from "../types.js";
import type { ActiveJob } from "./jobs.js";

export interface ParseAutoscaleResult {
  config: AutoscaleConfig | null;
  errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntegerInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

export function parseAutoscaleConfig(input: unknown): ParseAutoscaleResult {
  if (!isRecord(input)) {
    return {
      config: null,
      errors: ["Autoscaling configuration must be an object"],
    };
  }
  const errors: string[] = [];
  if (typeof input.enabled !== "boolean") {
    errors.push("enabled must be a boolean");
  }
  if (
    !isIntegerInRange(
      input.intervalSeconds,
      AUTOSCALE_MIN_INTERVAL_SECONDS,
      AUTOSCALE_MAX_INTERVAL_SECONDS,
    )
  ) {
    errors.push(
      `intervalSeconds must be an integer between ${AUTOSCALE_MIN_INTERVAL_SECONDS} and ${AUTOSCALE_MAX_INTERVAL_SECONDS}`,
    );
  }
  if (!Array.isArray(input.pools)) {
    errors.push("pools must be an array");
  }
  const rawPools = Array.isArray(input.pools) ? input.pools : [];
  if (rawPools.length > 100) {
    errors.push("pools must contain at most 100 entries");
  }
  const pools: AutoscalePoolConfig[] = [];
  const seen = new Set<string>();
  rawPools.slice(0, 100).forEach((raw, index) => {
    const prefix = `pools[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${prefix} must be an object`);
      return;
    }
    const repo = typeof raw.repo === "string" ? raw.repo.trim() : "";
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
      errors.push(`${prefix}.repo must use owner/repo`);
    }
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (!label) {
      errors.push(`${prefix}.label is required`);
    }
    if (typeof raw.enabled !== "boolean") {
      errors.push(`${prefix}.enabled must be a boolean`);
    }
    if (!isIntegerInRange(raw.min, 0, 1000)) {
      errors.push(`${prefix}.min must be an integer between 0 and 1000`);
    }
    if (!isIntegerInRange(raw.max, 0, 1000)) {
      errors.push(`${prefix}.max must be an integer between 0 and 1000`);
    }
    if (
      typeof raw.min === "number" &&
      typeof raw.max === "number" &&
      raw.max < raw.min
    ) {
      errors.push(`${prefix}.max must be greater than or equal to min`);
    }
    if (!isIntegerInRange(raw.idleTimeoutSeconds, 0, 86_400)) {
      errors.push(
        `${prefix}.idleTimeoutSeconds must be an integer between 0 and 86400`,
      );
    }
    const scaleCommand =
      typeof raw.scaleCommand === "string" ? raw.scaleCommand.trim() : "";
    if (raw.enabled === true && !scaleCommand) {
      errors.push(
        `${prefix}.scaleCommand is required when the pool is enabled`,
      );
    }
    if (scaleCommand.length > 4096) {
      errors.push(`${prefix}.scaleCommand must be at most 4096 characters`);
    }
    const key = `${repo.toLowerCase()}:${label.toLowerCase()}`;
    if (repo && label) {
      if (seen.has(key)) {
        errors.push(`${prefix} duplicates ${repo} pool ${label}`);
      }
      seen.add(key);
    }
    pools.push({
      repo,
      label,
      enabled: raw.enabled === true,
      min: typeof raw.min === "number" ? raw.min : 0,
      max: typeof raw.max === "number" ? raw.max : 0,
      idleTimeoutSeconds:
        typeof raw.idleTimeoutSeconds === "number" ? raw.idleTimeoutSeconds : 0,
      scaleCommand,
    });
  });
  if (errors.length > 0) {
    return { config: null, errors };
  }
  return {
    config: {
      enabled: input.enabled as boolean,
      intervalSeconds: input.intervalSeconds as number,
      pools,
    },
    errors: [],
  };
}

export function buildPoolKey(repo: string, label: string): string {
  return `${repo.toLowerCase()}:${label.toLowerCase()}`;
}

export function jobMatchesPool(labels: string[], poolLabel: string): boolean {
  const target = poolLabel.toLowerCase();
  return poolLabels(labels).some((label) => label.toLowerCase() === target);
}

export function countPoolJobs(
  jobs: ActiveJob[],
  poolLabel: string,
): { queued: number; running: number } {
  let queued = 0;
  let running = 0;
  for (const job of jobs) {
    if (!jobMatchesPool(job.labels, poolLabel)) continue;
    if (job.status === "in_progress") running++;
    else queued++;
  }
  return { queued, running };
}

export function scopeRunnerPool(
  pool: RunnerPool | null,
  instanceId: string,
): RunnerPool | null {
  if (!pool) return null;
  const id = instanceId.trim();
  if (!id) return pool;
  const runners = pool.runners.filter((runner) =>
    runnerBelongsToInstance(runner.labels, id),
  );
  let idle = 0;
  let busy = 0;
  let offline = 0;
  for (const runner of runners) {
    if (runner.status !== "online") offline++;
    else if (runner.busy) busy++;
    else idle++;
  }
  return {
    label: pool.label,
    total: runners.length,
    idle,
    busy,
    offline,
    runners,
  };
}

export interface PoolPlanInput {
  config: AutoscalePoolConfig;
  jobs: ActiveJob[];
  pool: RunnerPool | null;
  now: number;
  overSince: number | null;
  cooldownUntil: number | null;
}

export interface PoolPlan {
  target: number;
  action: ScaleAction;
  reason: string;
  execute: boolean;
  queued: number;
  running: number;
  idle: number;
  busy: number;
  offline: number;
  online: number;
  total: number;
  overSince: number | null;
  cooldownUntil: number | null;
}

export function planPoolScale(input: PoolPlanInput): PoolPlan {
  const { config, jobs, pool, now } = input;
  const { queued, running } = countPoolJobs(jobs, config.label);
  const idle = pool?.idle ?? 0;
  const busy = pool?.busy ?? 0;
  const offline = pool?.offline ?? 0;
  const online = idle + busy;
  const total = pool?.total ?? online + offline;
  const demand = queued + running;
  const target = Math.min(config.max, Math.max(config.min, demand));
  const base = {
    target,
    queued,
    running,
    idle,
    busy,
    offline,
    online,
    total,
    cooldownUntil: input.cooldownUntil,
  };
  if (!config.enabled) {
    return {
      ...base,
      action: "hold",
      reason: "Pool autoscaling is disabled",
      execute: false,
      overSince: null,
    };
  }
  const cooling = input.cooldownUntil !== null && now < input.cooldownUntil;
  if (online < target) {
    if (cooling) {
      return {
        ...base,
        action: "hold",
        reason: "Waiting for new runners to register",
        execute: false,
        overSince: null,
      };
    }
    return {
      ...base,
      action: "scale-up",
      reason: `Demand ${demand} exceeds online capacity ${online}`,
      execute: true,
      overSince: null,
    };
  }
  if (online > target) {
    const removable = online - target;
    if (idle < removable) {
      return {
        ...base,
        action: "hold",
        reason: "Not enough idle runners to scale down safely",
        execute: false,
        overSince: null,
      };
    }
    if (config.idleTimeoutSeconds > 0) {
      const overSince = input.overSince ?? now;
      if (now - overSince < config.idleTimeoutSeconds * 1000) {
        return {
          ...base,
          action: "hold",
          reason: `Waiting ${config.idleTimeoutSeconds}s idle timeout before scaling down`,
          execute: false,
          overSince,
        };
      }
    }
    if (cooling) {
      return {
        ...base,
        action: "hold",
        reason: "Waiting for scale-down cooldown",
        execute: false,
        overSince: input.overSince,
      };
    }
    return {
      ...base,
      action: "scale-down",
      reason: `Idle capacity exceeds target ${target}`,
      execute: true,
      overSince: null,
    };
  }
  if (offline > 0) {
    if (config.idleTimeoutSeconds > 0) {
      const overSince = input.overSince ?? now;
      if (now - overSince < config.idleTimeoutSeconds * 1000) {
        return {
          ...base,
          action: "hold",
          reason: "Waiting for idle timeout before pruning offline runners",
          execute: false,
          overSince,
        };
      }
    }
    if (cooling) {
      return {
        ...base,
        action: "hold",
        reason: "Waiting for prune cooldown",
        execute: false,
        overSince: input.overSince,
      };
    }
    return {
      ...base,
      action: "prune",
      reason: `${offline} offline runner(s) need cleanup`,
      execute: true,
      overSince: null,
    };
  }
  return {
    ...base,
    action: "hold",
    reason: "Online capacity matches target",
    execute: false,
    overSince: null,
  };
}

export function buildScaleEnvironment(
  config: AutoscalePoolConfig,
  plan: PoolPlan,
  instanceId = "",
): Record<string, string> {
  const id = instanceId.trim();
  return {
    GHA_DASH_REPO: config.repo,
    GHA_DASH_POOL: config.label,
    GHA_DASH_ACTION: plan.action,
    GHA_DASH_TARGET: String(plan.target),
    GHA_DASH_QUEUED: String(plan.queued),
    GHA_DASH_RUNNING: String(plan.running),
    GHA_DASH_IDLE: String(plan.idle),
    GHA_DASH_BUSY: String(plan.busy),
    GHA_DASH_OFFLINE: String(plan.offline),
    GHA_DASH_ONLINE: String(plan.online),
    GHA_DASH_TOTAL: String(plan.total),
    GHA_DASH_REASON: plan.reason,
    ...(id
      ? {
          GHA_DASH_INSTANCE_ID: id,
          GHA_DASH_INSTANCE_LABEL: runnerInstanceLabel(id),
        }
      : {}),
  };
}

export interface ScaleCommandResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

export interface ScaleCommandOptions {
  timeoutMs?: number;
  cwd?: string;
  maxOutputBytes?: number;
}

export function runScaleCommand(
  command: string,
  env: Record<string, string>,
  options: ScaleCommandOptions = {},
): Promise<ScaleCommandResult> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxOutputBytes = options.maxOutputBytes ?? 65_536;
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let outputBytes = 0;
    const child = spawn(command, {
      env: { ...process.env, ...env },
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: true,
      detached: process.platform !== "win32",
    });
    const killChild = () => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        return;
      }
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        ok: !timedOut && exitCode === 0,
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
      });
    };
    const count = (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        killChild();
        finish(null);
      }
    };
    child.stdout?.on("data", count);
    child.stderr?.on("data", count);
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
    timer = setTimeout(() => {
      timedOut = true;
      killChild();
      finish(null);
    }, timeoutMs);
  });
}
