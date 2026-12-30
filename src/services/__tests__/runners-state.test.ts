import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../state.js";
import {
  defaultConfig,
  type RepoRunners,
  type RunnersResponse,
} from "../../types.js";
import { Cache } from "../cache.js";

const mocks = vi.hoisted(() => ({
  fetchRunnersForRepos: vi.fn(),
}));

vi.mock("../runners.js", () => ({
  fetchRunnersForRepos: (...args: unknown[]) =>
    mocks.fetchRunnersForRepos(...args),
}));

const { __setStateForTests, getRunners } = await import("../../state.js");

function emptyRepo(repo: string, error: string | null): RepoRunners {
  return {
    repo,
    runners: [],
    pools: [],
    summary: { total: 0, idle: 0, busy: 0, offline: 0 },
    error,
  };
}

function response(repo: string, error: string | null): RunnersResponse {
  return {
    repos: [emptyRepo(repo, error)],
    checkedAt: new Date().toISOString(),
  };
}

function makeState(repo: string): AppState {
  return {
    config: { ...defaultConfig, repos: [repo], rateLimitFloor: 500 },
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

describe("getRunners", () => {
  beforeEach(() => {
    mocks.fetchRunnersForRepos.mockReset();
    __setStateForTests(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    __setStateForTests(null);
  });

  it("caches results for 45 seconds and shares in-flight requests", async () => {
    const state = makeState("owner/ttl");
    __setStateForTests(state);
    let resolveFetch: (value: RunnersResponse) => void = () => {};
    mocks.fetchRunnersForRepos.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const first = getRunners();
    const second = getRunners();
    resolveFetch(response("owner/ttl", null));
    const [a, b] = await Promise.all([first, second]);

    expect(a).toEqual(b);
    expect(mocks.fetchRunnersForRepos).toHaveBeenCalledTimes(1);

    await getRunners();
    expect(mocks.fetchRunnersForRepos).toHaveBeenCalledTimes(1);
  });

  it("skips the network when the rate-limit floor is reached", async () => {
    const state = makeState("owner/floor");
    state.rateLimit = {
      remaining: 100,
      limit: 5000,
      checkedAt: new Date(),
    };
    __setStateForTests(state);

    const result = await getRunners();

    expect(mocks.fetchRunnersForRepos).not.toHaveBeenCalled();
    expect(result.repos[0].error).toContain("Rate limit floor");
  });

  it("latches admin-permission failures for five minutes unless forced", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T00:00:00Z"));
    const state = makeState("owner/latch");
    __setStateForTests(state);
    mocks.fetchRunnersForRepos.mockResolvedValue(
      response(
        "owner/latch",
        "Reading self-hosted runners needs admin repository access",
      ),
    );

    await getRunners();
    expect(mocks.fetchRunnersForRepos).toHaveBeenCalledTimes(1);

    state.runnersCache = null;
    vi.advanceTimersByTime(60_000);
    const latched = await getRunners();
    expect(mocks.fetchRunnersForRepos).toHaveBeenCalledTimes(1);
    expect(latched.repos[0].error).toContain("admin repository access");

    await getRunners(true);
    expect(mocks.fetchRunnersForRepos).toHaveBeenCalledTimes(2);

    state.runnersCache = null;
    vi.advanceTimersByTime(6 * 60_000);
    mocks.fetchRunnersForRepos.mockResolvedValue(response("owner/latch", null));
    await getRunners();
    expect(mocks.fetchRunnersForRepos).toHaveBeenCalledTimes(3);
  });
});
