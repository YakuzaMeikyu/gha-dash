import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../state.js";
import {
  defaultConfig,
  type AutoscaleConfig,
  type AutoscalePoolConfig,
  type RunnerInfo,
  type RunnerPool,
  type RunnersResponse,
} from "../../types.js";
import { Cache } from "../cache.js";
import type { ActiveJob } from "../jobs.js";

const mocks = vi.hoisted(() => ({
  fetchRunnersForRepos: vi.fn(),
  fetchActiveJobsForRepo: vi.fn(),
  fetchRateLimit: vi.fn(),
  runScaleCommand: vi.fn(),
}));

vi.mock("../runners.js", () => ({
  fetchRunnersForRepos: (...args: unknown[]) =>
    mocks.fetchRunnersForRepos(...args),
}));

vi.mock("../jobs.js", () => ({
  fetchActiveJobsForRepo: (...args: unknown[]) =>
    mocks.fetchActiveJobsForRepo(...args),
}));

vi.mock("../github.js", () => ({
  fetchRateLimit: (...args: unknown[]) => mocks.fetchRateLimit(...args),
}));

vi.mock("../autoscaler.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../autoscaler.js")>();
  return {
    ...actual,
    runScaleCommand: (...args: unknown[]) => mocks.runScaleCommand(...args),
  };
});

const { __setStateForTests, reconcileAutoscaling, getAutoscaleStatus } =
  await import("../../state.js");

const poolConfig: AutoscalePoolConfig = {
  repo: "owner/repo",
  label: "ci-checks",
  enabled: true,
  min: 0,
  max: 2,
  idleTimeoutSeconds: 60,
  scaleCommand: "node scale.mjs",
};

function autoscaleConfig(
  overrides: Partial<AutoscaleConfig> = {},
): AutoscaleConfig {
  return {
    enabled: true,
    intervalSeconds: 10,
    pools: [poolConfig],
    ...overrides,
  };
}

function makeState(config: AutoscaleConfig): AppState {
  return {
    config: {
      ...defaultConfig,
      repos: ["owner/repo"],
      rateLimitFloor: 500,
      autoscale: config,
    },
    octokit: {} as AppState["octokit"],
    runsOctokit: {} as AppState["runsOctokit"],
    token: "test-token",
    etagCache: {} as AppState["etagCache"],
    username: "tester",
    cache: new Cache<never[]>(60),
    repoCanPush: new Map(),
    workflowIds: new Map(),
    rateLimit: null,
    runnersCache: null,
  };
}

function runnersResponse(pools: RunnerPool[]): RunnersResponse {
  return {
    repos: [
      {
        repo: "owner/repo",
        runners: [],
        pools,
        summary: {
          total: pools.reduce((sum, pool) => sum + pool.total, 0),
          idle: pools.reduce((sum, pool) => sum + pool.idle, 0),
          busy: pools.reduce((sum, pool) => sum + pool.busy, 0),
          offline: pools.reduce((sum, pool) => sum + pool.offline, 0),
        },
        error: null,
      },
    ],
    checkedAt: new Date().toISOString(),
  };
}

function pool(overrides: Partial<RunnerPool> = {}): RunnerPool {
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

function job(id: number, status: string): ActiveJob {
  return {
    id,
    runId: 1,
    name: `job-${id}`,
    status,
    labels: ["self-hosted", "linux", "ci-checks"],
  };
}

describe("autoscaling reconcile", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T00:00:00Z"));
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.fetchRateLimit.mockResolvedValue({ remaining: 5000, limit: 5000 });
    mocks.fetchRunnersForRepos.mockResolvedValue(runnersResponse([]));
    mocks.fetchActiveJobsForRepo.mockResolvedValue([]);
    mocks.runScaleCommand.mockResolvedValue({
      ok: true,
      exitCode: 0,
      timedOut: false,
      durationMs: 5,
    });
    __setStateForTests(null);
  });

  afterEach(() => {
    __setStateForTests(null);
    vi.useRealTimers();
  });

  it("scales up queued demand and enforces the registration cooldown", async () => {
    const state = makeState(autoscaleConfig());
    __setStateForTests(state);
    mocks.fetchActiveJobsForRepo.mockResolvedValue([job(1, "queued")]);

    const first = await reconcileAutoscaling();

    expect(mocks.runScaleCommand).toHaveBeenCalledTimes(1);
    expect(mocks.runScaleCommand.mock.calls[0][0]).toBe("node scale.mjs");
    expect(mocks.runScaleCommand.mock.calls[0][1]).toMatchObject({
      GHA_DASH_REPO: "owner/repo",
      GHA_DASH_POOL: "ci-checks",
      GHA_DASH_ACTION: "scale-up",
      GHA_DASH_TARGET: "1",
      GHA_DASH_QUEUED: "1",
      GHA_DASH_RUNNING: "0",
      GHA_DASH_ONLINE: "0",
    });
    expect(first.pools[0]).toMatchObject({
      action: "scale-up",
      target: 1,
      queued: 1,
      running: 0,
      online: 0,
      lastAction: "scale-up",
      lastTarget: 1,
      lastCommandOk: true,
      error: null,
    });

    const second = await reconcileAutoscaling();

    expect(mocks.runScaleCommand).toHaveBeenCalledTimes(1);
    expect(second.pools[0].action).toBe("hold");
    expect(second.pools[0].reason).toContain("register");
    expect(getAutoscaleStatus()).toEqual(second);
  });

  it("counts only this machine's runners when planning capacity", async () => {
    const state = makeState(autoscaleConfig());
    state.config.instanceId = "machine-a";
    __setStateForTests(state);
    mocks.fetchActiveJobsForRepo.mockResolvedValue([
      job(1, "queued"),
      job(2, "queued"),
    ]);
    mocks.fetchRunnersForRepos.mockResolvedValue(
      runnersResponse([
        pool({
          total: 3,
          idle: 3,
          runners: [
            runnerInfo(1, [
              "self-hosted",
              "ci-checks",
              "gha-dash-instance-machine-a",
            ]),
            runnerInfo(2, [
              "self-hosted",
              "ci-checks",
              "gha-dash-instance-machine-b",
            ]),
            runnerInfo(3, [
              "self-hosted",
              "ci-checks",
              "gha-dash-instance-machine-b",
            ]),
          ],
        }),
      ]),
    );

    const status = await reconcileAutoscaling();

    expect(status.pools[0]).toMatchObject({
      action: "scale-up",
      target: 2,
      online: 1,
      idle: 1,
      total: 1,
      queued: 2,
    });
    expect(mocks.runScaleCommand).toHaveBeenCalledTimes(1);
    expect(mocks.runScaleCommand.mock.calls[0][1]).toMatchObject({
      GHA_DASH_INSTANCE_ID: "machine-a",
      GHA_DASH_INSTANCE_LABEL: "gha-dash-instance-machine-a",
      GHA_DASH_ONLINE: "1",
      GHA_DASH_TARGET: "2",
    });
  });

  it("waits for the idle timeout, then scales down idle capacity", async () => {
    const state = makeState(
      autoscaleConfig({
        pools: [{ ...poolConfig, idleTimeoutSeconds: 60 }],
      }),
    );
    __setStateForTests(state);
    mocks.fetchRunnersForRepos.mockResolvedValue(
      runnersResponse([pool({ total: 2, idle: 2 })]),
    );

    const waiting = await reconcileAutoscaling();
    expect(mocks.runScaleCommand).not.toHaveBeenCalled();
    expect(waiting.pools[0].action).toBe("hold");
    expect(waiting.pools[0].reason).toContain("idle timeout");

    vi.advanceTimersByTime(60_000);
    const scaled = await reconcileAutoscaling();

    expect(mocks.runScaleCommand).toHaveBeenCalledTimes(1);
    expect(mocks.runScaleCommand.mock.calls[0][1]).toMatchObject({
      GHA_DASH_ACTION: "scale-down",
      GHA_DASH_TARGET: "0",
      GHA_DASH_IDLE: "2",
      GHA_DASH_ONLINE: "2",
    });
    expect(scaled.pools[0]).toMatchObject({
      action: "scale-down",
      online: 2,
      target: 0,
      lastAction: "scale-down",
      lastTarget: 0,
    });
  });

  it("reports command failures without advancing cooldown", async () => {
    const state = makeState(autoscaleConfig());
    __setStateForTests(state);
    mocks.fetchActiveJobsForRepo.mockResolvedValue([job(1, "queued")]);
    mocks.runScaleCommand.mockResolvedValue({
      ok: false,
      exitCode: 2,
      timedOut: false,
      durationMs: 3,
    });

    const failed = await reconcileAutoscaling();
    expect(failed.pools[0]).toMatchObject({
      action: "scale-up",
      lastCommandOk: false,
      error: "Scale command exited with code 2",
    });

    const retried = await reconcileAutoscaling();
    expect(mocks.runScaleCommand).toHaveBeenCalledTimes(2);
    expect(retried.pools[0].action).toBe("scale-up");
  });

  it("skips reconcile when autoscaling is disabled", async () => {
    const state = makeState(autoscaleConfig({ enabled: false }));
    __setStateForTests(state);

    const status = await reconcileAutoscaling();

    expect(status.enabled).toBe(false);
    expect(status.error).toBe("Autoscaling is disabled");
    expect(mocks.fetchRateLimit).not.toHaveBeenCalled();
    expect(mocks.fetchActiveJobsForRepo).not.toHaveBeenCalled();
    expect(mocks.runScaleCommand).not.toHaveBeenCalled();
  });

  it("skips reconcile below the rate limit floor", async () => {
    const state = makeState(autoscaleConfig());
    state.rateLimit = { remaining: 100, limit: 5000, checkedAt: new Date() };
    __setStateForTests(state);
    mocks.fetchRateLimit.mockResolvedValue({ remaining: 100, limit: 5000 });

    const status = await reconcileAutoscaling();

    expect(status.error).toContain("Rate limit floor");
    expect(mocks.fetchActiveJobsForRepo).not.toHaveBeenCalled();
    expect(mocks.runScaleCommand).not.toHaveBeenCalled();
  });

  it("does not scale when runner listing or queue fetching fails", async () => {
    const state = makeState(autoscaleConfig());
    __setStateForTests(state);
    mocks.fetchRunnersForRepos.mockResolvedValue({
      repos: [
        {
          repo: "owner/repo",
          runners: [],
          pools: [],
          summary: { total: 0, idle: 0, busy: 0, offline: 0 },
          error: "Reading self-hosted runners needs admin repository access",
        },
      ],
      checkedAt: new Date().toISOString(),
    });

    const runnerError = await reconcileAutoscaling();
    expect(runnerError.pools[0]).toMatchObject({
      action: "hold",
      reason: "Runner list unavailable",
      error: "Reading self-hosted runners needs admin repository access",
    });
    expect(mocks.runScaleCommand).not.toHaveBeenCalled();

    __setStateForTests(null);
    const second = makeState(autoscaleConfig());
    __setStateForTests(second);
    mocks.fetchRunnersForRepos.mockResolvedValue(runnersResponse([]));
    mocks.fetchActiveJobsForRepo.mockRejectedValue(new Error("queue down"));

    const queueError = await reconcileAutoscaling();
    expect(queueError.pools[0]).toMatchObject({
      action: "hold",
      reason: "Queue unavailable",
      error: "queue down",
    });
    expect(mocks.runScaleCommand).not.toHaveBeenCalled();
  });
});
