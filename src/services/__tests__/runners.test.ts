import { Octokit } from "@octokit/rest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { groupRunnersIntoPools, type RunnerInfo } from "../../types.js";
import {
  fetchRepoRunners,
  fetchRunnersForRepos,
  toRunnerInfo,
} from "../runners.js";

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function makeOctokit(): Octokit {
  return new Octokit({ auth: "test-token" });
}

function runner(
  id: number,
  name: string,
  labels: string[],
  overrides: Partial<RunnerInfo> = {},
): RunnerInfo {
  return {
    id,
    name,
    os: "linux",
    status: "online",
    busy: false,
    ephemeral: false,
    version: "2.330.0",
    labels,
    ...overrides,
  };
}

describe("toRunnerInfo", () => {
  it("flattens labels and defaults optional fields", () => {
    expect(
      toRunnerInfo({
        id: 1,
        name: "runner-a",
        os: "linux",
        status: "online",
        busy: false,
        labels: [
          { id: 1, name: "self-hosted", type: "read-only" },
          { id: 2, name: "ci-checks", type: "custom" },
        ],
      }),
    ).toEqual({
      id: 1,
      name: "runner-a",
      os: "linux",
      status: "online",
      busy: false,
      ephemeral: false,
      version: null,
      labels: ["self-hosted", "ci-checks"],
    });
  });
});

describe("groupRunnersIntoPools", () => {
  it("groups by custom labels and drops generic OS/arch labels", () => {
    const { pools, summary } = groupRunnersIntoPools([
      runner(1, "deploy-1", ["self-hosted", "Linux", "X64", "ci-checks"]),
      runner(2, "deploy-2", ["self-hosted", "Linux", "X64", "ci-checks"], {
        busy: true,
      }),
      runner(3, "cd-1", ["self-hosted", "Linux", "X64", "ci-deploy"], {
        status: "offline",
      }),
      runner(4, "plain-1", ["self-hosted", "Linux", "X64"]),
    ]);

    expect(summary).toEqual({ total: 4, idle: 2, busy: 1, offline: 1 });
    expect(pools.map((pool) => pool.label)).toEqual([
      "ci-checks",
      "ci-deploy",
      "default",
    ]);
    const deploy = pools.find((pool) => pool.label === "ci-checks")!;
    expect(deploy).toMatchObject({ total: 2, idle: 1, busy: 1, offline: 0 });
    expect(deploy.runners.map((r) => r.name)).toEqual(["deploy-1", "deploy-2"]);
    expect(pools.find((pool) => pool.label === "default")!.total).toBe(1);
  });

  it("returns empty pools for no runners", () => {
    expect(groupRunnersIntoPools([])).toEqual({
      pools: [],
      summary: { total: 0, idle: 0, busy: 0, offline: 0 },
    });
  });
});

describe("fetchRepoRunners", () => {
  it("maps registered runners and their pools", async () => {
    server.use(
      http.get("https://api.github.com/repos/owner/repo/actions/runners", () =>
        HttpResponse.json({
          total_count: 2,
          runners: [
            {
              id: 11,
              name: "deploy-runner-1",
              os: "linux",
              status: "online",
              busy: false,
              ephemeral: true,
              version: "2.331.0",
              labels: [
                { id: 1, name: "self-hosted" },
                { id: 2, name: "ci-checks" },
              ],
            },
            {
              id: 12,
              name: "cd-runner-1",
              os: "linux",
              status: "offline",
              busy: false,
              labels: [
                { id: 1, name: "self-hosted" },
                { id: 3, name: "ci-deploy" },
              ],
            },
          ],
        }),
      ),
    );

    const result = await fetchRepoRunners(makeOctokit(), "owner", "repo");

    expect(result.error).toBeNull();
    expect(result.repo).toBe("owner/repo");
    expect(result.runners.map((r) => r.name)).toEqual([
      "deploy-runner-1",
      "cd-runner-1",
    ]);
    expect(result.runners[0].ephemeral).toBe(true);
    expect(result.pools.map((p) => p.label)).toEqual([
      "ci-checks",
      "ci-deploy",
    ]);
    expect(result.summary).toEqual({
      total: 2,
      idle: 1,
      busy: 0,
      offline: 1,
    });
  });

  it("reports admin-permission errors per repo", async () => {
    server.use(
      http.get("https://api.github.com/repos/owner/repo/actions/runners", () =>
        HttpResponse.json(
          { message: "Resource not accessible" },
          { status: 403 },
        ),
      ),
    );

    const result = await fetchRepoRunners(makeOctokit(), "owner", "repo");

    expect(result.error).toBe(
      "Reading self-hosted runners needs admin repository access",
    );
    expect(result.runners).toEqual([]);
    expect(result.pools).toEqual([]);
  });
});

describe("fetchRunnersForRepos", () => {
  it("fetches every watched repo and records checkedAt", async () => {
    server.use(
      http.get("https://api.github.com/repos/owner/a/actions/runners", () =>
        HttpResponse.json({ total_count: 0, runners: [] }),
      ),
      http.get("https://api.github.com/repos/owner/b/actions/runners", () =>
        HttpResponse.json({ total_count: 0, runners: [] }),
      ),
    );

    const result = await fetchRunnersForRepos(makeOctokit(), [
      "owner/b",
      "owner/a",
    ]);

    expect(result.repos.map((repo) => repo.repo)).toEqual([
      "owner/a",
      "owner/b",
    ]);
    expect(new Date(result.checkedAt).getTime()).not.toBeNaN();
  });
});
