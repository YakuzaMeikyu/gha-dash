import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  AutoscalePoolConfig,
  RunnerInfo,
  RunnerPool,
} from "../../types.js";
import { defaultAutoscaleConfig } from "../../types.js";
import {
  buildPoolKey,
  buildScaleEnvironment,
  countPoolJobs,
  jobMatchesPool,
  parseAutoscaleConfig,
  planPoolScale,
  runScaleCommand,
  scopeRunnerPool,
} from "../autoscaler.js";
import type { ActiveJob } from "../jobs.js";

const basePool: AutoscalePoolConfig = {
  repo: "owner/repo",
  label: "ci-checks",
  enabled: true,
  min: 0,
  max: 2,
  idleTimeoutSeconds: 60,
  scaleCommand: "node scale.mjs",
};

function runnerPool(overrides: Partial<RunnerPool> = {}): RunnerPool {
  return {
    label: "ci-checks",
    total: 0,
    idle: 0,
    busy: 0,
    offline: 0,
    runners: [],
    ...overrides,
  };
}

function runnerInfo(
  id: number,
  labels: string[],
  overrides: Partial<RunnerInfo> = {},
): RunnerInfo {
  return {
    id,
    name: `runner-${id}`,
    os: "Linux",
    status: "online",
    busy: false,
    ephemeral: false,
    version: null,
    labels,
    ...overrides,
  };
}

function job(
  id: number,
  status: string,
  labels: string[] = ["self-hosted", "linux", "ci-checks"],
): ActiveJob {
  return { id, runId: 1, name: `job-${id}`, status, labels };
}

describe("parseAutoscaleConfig", () => {
  it("accepts a valid configuration and trims display strings", () => {
    const parsed = parseAutoscaleConfig({
      enabled: true,
      intervalSeconds: 30,
      pools: [
        {
          repo: " owner/repo ",
          label: " ci-checks ",
          enabled: true,
          min: 0,
          max: 4,
          idleTimeoutSeconds: 60,
          scaleCommand: "  node scale.mjs  ",
        },
      ],
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.config).toEqual({
      enabled: true,
      intervalSeconds: 30,
      pools: [
        {
          repo: "owner/repo",
          label: "ci-checks",
          enabled: true,
          min: 0,
          max: 4,
          idleTimeoutSeconds: 60,
          scaleCommand: "node scale.mjs",
        },
      ],
    });
  });

  it("rejects malformed values and duplicate pools", () => {
    const parsed = parseAutoscaleConfig({
      enabled: "yes",
      intervalSeconds: 5,
      pools: [
        { repo: "bad", label: "", enabled: true, min: 3, max: 1 },
        {
          repo: "owner/repo",
          label: "ci",
          enabled: true,
          min: 0,
          max: 1,
          idleTimeoutSeconds: 0,
          scaleCommand: "",
        },
        {
          repo: "OWNER/REPO",
          label: "CI",
          enabled: false,
          min: 0,
          max: 1,
          idleTimeoutSeconds: 0,
          scaleCommand: "",
        },
      ],
    });
    expect(parsed.config).toBeNull();
    expect(parsed.errors).toEqual(
      expect.arrayContaining([
        "enabled must be a boolean",
        "intervalSeconds must be an integer between 10 and 3600",
        "pools[0].repo must use owner/repo",
        "pools[0].label is required",
        "pools[0].max must be greater than or equal to min",
        "pools[0].idleTimeoutSeconds must be an integer between 0 and 86400",
        "pools[1].scaleCommand is required when the pool is enabled",
        "pools[2] duplicates OWNER/REPO pool CI",
      ]),
    );
  });

  it("allows disabled pools without a scale command", () => {
    const parsed = parseAutoscaleConfig({
      enabled: false,
      intervalSeconds: 30,
      pools: [
        {
          repo: "owner/repo",
          label: "ci",
          enabled: false,
          min: 0,
          max: 1,
          idleTimeoutSeconds: 0,
          scaleCommand: "",
        },
      ],
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.config?.pools[0].enabled).toBe(false);
  });

  it("has a disabled default config", () => {
    expect(defaultAutoscaleConfig.enabled).toBe(false);
    expect(defaultAutoscaleConfig.pools).toEqual([]);
  });
});

describe("pool job matching", () => {
  it("matches custom labels case-insensitively and ignores generic labels", () => {
    expect(
      jobMatchesPool(["self-hosted", "linux", "CI-Checks"], "ci-checks"),
    ).toBe(true);
    expect(
      jobMatchesPool(
        ["self-hosted", "linux", "x64", "wechat-push-deploy"],
        "linux",
      ),
    ).toBe(false);
    expect(jobMatchesPool(["self-hosted", "linux"], "default")).toBe(true);
    expect(jobMatchesPool(["self-hosted", "linux", "ci"], "cdn")).toBe(false);
  });

  it("counts queued and running jobs separately", () => {
    const jobs = [
      job(1, "queued"),
      job(2, "waiting"),
      job(3, "in_progress"),
      job(4, "in_progress", ["self-hosted", "other"]),
    ];
    expect(countPoolJobs(jobs, "ci-checks")).toEqual({
      queued: 2,
      running: 1,
    });
  });

  it("builds stable runtime keys", () => {
    expect(buildPoolKey("Owner/Repo", "CI-Checks")).toBe(
      "owner/repo:ci-checks",
    );
  });
});

describe("scopeRunnerPool", () => {
  it("counts only runners labelled for this machine instance", () => {
    const pool = runnerPool({
      total: 4,
      runners: [
        runnerInfo(1, [
          "self-hosted",
          "ci-checks",
          "gha-dash-instance-machine-a",
        ]),
        runnerInfo(
          2,
          ["self-hosted", "ci-checks", "gha-dash-instance-machine-a"],
          { busy: true },
        ),
        runnerInfo(3, [
          "self-hosted",
          "ci-checks",
          "gha-dash-instance-machine-b",
        ]),
        runnerInfo(4, ["self-hosted", "ci-checks"], { status: "offline" }),
      ],
    });
    const scoped = scopeRunnerPool(pool, "machine-a");
    expect(scoped).toMatchObject({
      label: "ci-checks",
      total: 2,
      idle: 1,
      busy: 1,
      offline: 0,
    });
    expect(scoped?.runners.map((runner) => runner.id)).toEqual([1, 2]);
  });

  it("leaves the pool unchanged without an instance id", () => {
    const pool = runnerPool({
      total: 1,
      runners: [runnerInfo(1, ["self-hosted", "ci-checks"])],
    });
    expect(scopeRunnerPool(pool, "")).toBe(pool);
    expect(scopeRunnerPool(null, "machine-a")).toBeNull();
  });
});

describe("planPoolScale", () => {
  const now = new Date("2026-12-30T00:00:00Z").getTime();

  it("scales up when demand exceeds online capacity", () => {
    const plan = planPoolScale({
      config: basePool,
      jobs: [job(1, "queued"), job(2, "in_progress")],
      pool: runnerPool({ total: 1, idle: 1 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(plan.target).toBe(2);
    expect(plan.action).toBe("scale-up");
    expect(plan.execute).toBe(true);
    expect(plan.queued).toBe(1);
    expect(plan.running).toBe(1);
    expect(plan.online).toBe(1);
  });

  it("clamps target to min and max", () => {
    const above = planPoolScale({
      config: { ...basePool, min: 1, max: 2 },
      jobs: [job(1, "queued"), job(2, "queued"), job(3, "queued")],
      pool: runnerPool({ total: 2, idle: 1, busy: 1 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(above.target).toBe(2);
    expect(above.action).toBe("hold");

    const below = planPoolScale({
      config: { ...basePool, min: 1, max: 2 },
      jobs: [],
      pool: runnerPool({ total: 0 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(below.target).toBe(1);
    expect(below.action).toBe("scale-up");
  });

  it("holds when online capacity matches target", () => {
    const plan = planPoolScale({
      config: basePool,
      jobs: [job(1, "queued"), job(2, "in_progress")],
      pool: runnerPool({ total: 2, idle: 1, busy: 1 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(plan.action).toBe("hold");
    expect(plan.execute).toBe(false);
  });

  it("holds scale-up during the registration cooldown", () => {
    const plan = planPoolScale({
      config: basePool,
      jobs: [job(1, "queued")],
      pool: runnerPool({ total: 0 }),
      now,
      overSince: null,
      cooldownUntil: now + 5_000,
    });
    expect(plan.action).toBe("hold");
    expect(plan.execute).toBe(false);
    expect(plan.reason).toContain("register");
  });

  it("waits for the idle timeout before scaling down", () => {
    const waiting = planPoolScale({
      config: basePool,
      jobs: [],
      pool: runnerPool({ total: 2, idle: 2 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(waiting.action).toBe("hold");
    expect(waiting.overSince).toBe(now);

    const stillWaiting = planPoolScale({
      config: basePool,
      jobs: [],
      pool: runnerPool({ total: 2, idle: 2 }),
      now: now + 59_000,
      overSince: waiting.overSince,
      cooldownUntil: null,
    });
    expect(stillWaiting.action).toBe("hold");
    expect(stillWaiting.overSince).toBe(now);

    const ready = planPoolScale({
      config: basePool,
      jobs: [],
      pool: runnerPool({ total: 2, idle: 2 }),
      now: now + 60_000,
      overSince: stillWaiting.overSince,
      cooldownUntil: null,
    });
    expect(ready.action).toBe("scale-down");
    expect(ready.execute).toBe(true);
    expect(ready.target).toBe(0);
  });

  it("does not scale down busy capacity", () => {
    const plan = planPoolScale({
      config: basePool,
      jobs: [],
      pool: runnerPool({ total: 2, idle: 1, busy: 1 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(plan.action).toBe("hold");
    expect(plan.reason).toContain("idle");
    expect(plan.overSince).toBeNull();
  });

  it("prunes offline runners after the idle timeout", () => {
    const waiting = planPoolScale({
      config: basePool,
      jobs: [],
      pool: runnerPool({ total: 1, offline: 1 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(waiting.action).toBe("hold");
    expect(waiting.overSince).toBe(now);

    const ready = planPoolScale({
      config: basePool,
      jobs: [],
      pool: runnerPool({ total: 1, offline: 1 }),
      now: now + 60_000,
      overSince: waiting.overSince,
      cooldownUntil: null,
    });
    expect(ready.action).toBe("prune");
    expect(ready.execute).toBe(true);
  });

  it("holds for a disabled pool", () => {
    const plan = planPoolScale({
      config: { ...basePool, enabled: false },
      jobs: [job(1, "queued")],
      pool: runnerPool({ total: 0 }),
      now,
      overSince: null,
      cooldownUntil: null,
    });
    expect(plan.action).toBe("hold");
    expect(plan.execute).toBe(false);
    expect(plan.reason).toContain("disabled");
  });
});

describe("scale command", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("passes pool state through the environment", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gha-dash-scale-"));
    tempDirs.push(dir);
    const script = join(dir, "capture.mjs");
    const output = join(dir, "env.json");
    await writeFile(
      script,
      "import { writeFileSync } from 'node:fs';\n" +
        "writeFileSync(process.argv[2], JSON.stringify(process.env));\n",
    );
    const config = { ...basePool, max: 3 };
    const plan = planPoolScale({
      config,
      jobs: [job(1, "queued"), job(2, "in_progress")],
      pool: runnerPool({ total: 1, idle: 1 }),
      now: Date.now(),
      overSince: null,
      cooldownUntil: null,
    });
    const env = buildScaleEnvironment(config, plan, "machine-a");
    const result = await runScaleCommand(`node "${script}" "${output}"`, env);
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    const captured = JSON.parse(await readFile(output, "utf-8"));
    expect(captured.GHA_DASH_REPO).toBe("owner/repo");
    expect(captured.GHA_DASH_POOL).toBe("ci-checks");
    expect(captured.GHA_DASH_ACTION).toBe("scale-up");
    expect(captured.GHA_DASH_TARGET).toBe("2");
    expect(captured.GHA_DASH_QUEUED).toBe("1");
    expect(captured.GHA_DASH_RUNNING).toBe("1");
    expect(captured.GHA_DASH_ONLINE).toBe("1");
    expect(captured.GHA_DASH_INSTANCE_ID).toBe("machine-a");
    expect(captured.GHA_DASH_INSTANCE_LABEL).toBe(
      "gha-dash-instance-machine-a",
    );
  });

  it("reports non-zero exit codes and timeouts without leaking output", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gha-dash-scale-"));
    tempDirs.push(dir);
    const failing = join(dir, "fail.mjs");
    await writeFile(
      failing,
      "process.stderr.write('secret-token-value');\nprocess.exit(3);\n",
    );
    const failed = await runScaleCommand(`node "${failing}"`, {});
    expect(failed.ok).toBe(false);
    expect(failed.exitCode).toBe(3);
    expect(failed.timedOut).toBe(false);
    expect(JSON.stringify(failed)).not.toContain("secret-token-value");

    const slow = join(dir, "slow.mjs");
    await writeFile(slow, "setTimeout(() => {}, 5000);\n");
    const timedOut = await runScaleCommand(
      `node "${slow}"`,
      {},
      { timeoutMs: 200 },
    );
    expect(timedOut.ok).toBe(false);
    expect(timedOut.timedOut).toBe(true);
  });
});
