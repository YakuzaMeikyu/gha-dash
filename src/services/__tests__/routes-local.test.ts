import { EventEmitter } from "node:events";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowRunDetail } from "../../types.js";

const mocks = vi.hoisted(() => ({
  updateConfig: vi.fn(),
  refreshAvailableRepos: vi.fn(),
  refreshRuns: vi.fn(),
  refreshRepo: vi.fn(),
  getRunners: vi.fn(),
  fetchRunDetail: vi.fn(),
  fetchJobLog: vi.fn(),
  rerunWorkflow: vi.fn(),
  cancelWorkflowRun: vi.fn(),
  rerunJob: vi.fn(),
  getAutoscaleStatus: vi.fn(),
  reconcileAutoscaling: vi.fn(),
}));

const stateEvents = new EventEmitter();
const octokit = { kind: "cached" };
const runsOctokit = { kind: "runs" };

vi.mock("../../state.js", () => ({
  getAppState: () => ({
    config: {
      repos: ["owner/repo"],
      availableRepos: ["owner/repo"],
      branches: {},
      hiddenWorkflows: [],
      refreshInterval: 60,
      rateLimitFloor: 500,
      rateBudgetPct: 50,
      port: 3131,
      autoscale: {
        enabled: false,
        intervalSeconds: 30,
        pools: [],
      },
    },
    octokit,
    runsOctokit,
    token: "secret-token",
    cache: { entries: () => [] },
    repoCanPush: new Map(),
    rateLimit: null,
  }),
  refreshing: false,
  stateEvents,
  getRunners: (...args: unknown[]) => mocks.getRunners(...args),
  updateConfig: (...args: unknown[]) => mocks.updateConfig(...args),
  refreshAvailableRepos: (...args: unknown[]) =>
    mocks.refreshAvailableRepos(...args),
  refreshRuns: (...args: unknown[]) => mocks.refreshRuns(...args),
  refreshRepo: (...args: unknown[]) => mocks.refreshRepo(...args),
  getAutoscaleStatus: (...args: unknown[]) => mocks.getAutoscaleStatus(...args),
  reconcileAutoscaling: (...args: unknown[]) =>
    mocks.reconcileAutoscaling(...args),
}));

vi.mock("../runDetail.js", () => ({
  fetchRunDetail: (...args: unknown[]) => mocks.fetchRunDetail(...args),
  fetchJobLog: (...args: unknown[]) => mocks.fetchJobLog(...args),
  rerunWorkflow: (...args: unknown[]) => mocks.rerunWorkflow(...args),
  cancelWorkflowRun: (...args: unknown[]) => mocks.cancelWorkflowRun(...args),
  rerunJob: (...args: unknown[]) => mocks.rerunJob(...args),
}));

const { createApp } = await import("../../server.js");

const detail: WorkflowRunDetail = {
  run: {
    runId: 42,
    runNumber: 17,
    workflowId: 100,
    workflowName: "ci",
    repo: "owner/repo",
    status: "completed",
    conclusion: "failure",
    branch: "main",
    commitSha: "abc1234",
    commitMessage: "test",
    duration: 60_000,
    createdAt: "2026-12-30T01:00:00Z",
    htmlUrl: "https://github.com/owner/repo/actions/runs/42",
    workflowPath: ".github/workflows/ci.yml",
    startedAt: "2026-12-30T01:00:00Z",
    event: "push",
    actor: "octocat",
  },
  runAttempt: 1,
  runStartedAt: "2026-12-30T01:00:00Z",
  updatedAt: "2026-12-30T01:01:00Z",
  jobs: [],
};

describe("run detail and runner routes", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.refreshRepo.mockResolvedValue(undefined);
    app = createApp();
  });

  it("GET /api/runs/:owner/:repo/:runId returns jobs and steps", async () => {
    mocks.fetchRunDetail.mockResolvedValue(detail);

    const res = await request(app).get("/api/runs/owner/repo/42");

    expect(res.status).toBe(200);
    expect(res.body.run.runId).toBe(42);
    expect(mocks.fetchRunDetail).toHaveBeenCalledWith(
      runsOctokit,
      "owner",
      "repo",
      42,
    );
  });

  it("rejects non-numeric run ids", async () => {
    const res = await request(app).get("/api/runs/owner/repo/abc");
    expect(res.status).toBe(400);
    expect(mocks.fetchRunDetail).not.toHaveBeenCalled();
  });

  it("maps GitHub errors to JSON responses", async () => {
    mocks.fetchRunDetail.mockRejectedValue(
      Object.assign(new Error("nope"), { status: 404 }),
    );
    const res = await request(app).get("/api/runs/owner/repo/42");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Not found on GitHub");
  });

  it("POST /api/runs/:owner/:repo/:runId/rerun supports failed-only", async () => {
    mocks.rerunWorkflow.mockResolvedValue(undefined);
    const res = await request(app)
      .post("/api/runs/owner/repo/42/rerun")
      .send({ failedOnly: true });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, message: "Re-running failed jobs" });
    expect(mocks.rerunWorkflow).toHaveBeenCalledWith(
      octokit,
      "owner",
      "repo",
      42,
      true,
    );
    expect(mocks.refreshRepo).toHaveBeenCalledWith("owner/repo");
  });

  it("POST /api/runs/:owner/:repo/:runId/cancel cancels the run", async () => {
    mocks.cancelWorkflowRun.mockResolvedValue(undefined);
    const res = await request(app)
      .post("/api/runs/owner/repo/42/cancel")
      .send({});
    expect(res.status).toBe(200);
    expect(mocks.cancelWorkflowRun).toHaveBeenCalledWith(
      octokit,
      "owner",
      "repo",
      42,
    );
    expect(mocks.refreshRepo).toHaveBeenCalledWith("owner/repo");
  });

  it("maps permission errors from actions", async () => {
    mocks.rerunWorkflow.mockRejectedValue(
      Object.assign(new Error("Resource not accessible"), { status: 403 }),
    );
    const res = await request(app)
      .post("/api/runs/owner/repo/42/rerun")
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("Permission denied");
  });

  it("POST /api/jobs/:owner/:repo/:jobId/rerun re-runs a job", async () => {
    mocks.rerunJob.mockResolvedValue(undefined);
    const res = await request(app)
      .post("/api/jobs/owner/repo/7/rerun")
      .send({});
    expect(res.status).toBe(200);
    expect(mocks.rerunJob).toHaveBeenCalledWith(octokit, "owner", "repo", 7);
  });

  it("GET /api/jobs/:owner/:repo/:jobId/log returns the decoded log", async () => {
    mocks.fetchJobLog.mockResolvedValue({
      log: "hello\n",
      truncated: false,
      bytes: 6,
    });
    const res = await request(app).get("/api/jobs/owner/repo/7/log");
    expect(res.status).toBe(200);
    expect(res.body.log).toBe("hello\n");
    expect(mocks.fetchJobLog).toHaveBeenCalledWith(
      "secret-token",
      "owner",
      "repo",
      7,
    );
  });

  it("rejects mutation requests that are not JSON", async () => {
    const res = await request(app)
      .post("/api/runs/owner/repo/42/cancel")
      .set("Content-Type", "text/plain")
      .send("failedOnly=false");
    expect(res.status).toBe(415);
    expect(mocks.cancelWorkflowRun).not.toHaveBeenCalled();
  });

  it("rejects cross-origin mutation requests", async () => {
    const res = await request(app)
      .post("/api/runs/owner/repo/42/rerun")
      .set("Origin", "http://evil.example")
      .send({ failedOnly: true });
    expect(res.status).toBe(403);
    expect(mocks.rerunWorkflow).not.toHaveBeenCalled();
  });

  it("accepts same-origin mutation requests", async () => {
    mocks.rerunWorkflow.mockResolvedValue(undefined);
    const res = await request(app)
      .post("/api/runs/owner/repo/42/rerun")
      .set("Host", "127.0.0.1:3131")
      .set("Origin", "http://127.0.0.1:3131")
      .send({ failedOnly: false });
    expect(res.status).toBe(200);
    expect(mocks.rerunWorkflow).toHaveBeenCalledOnce();
  });

  it("refuses actions on repositories the panel does not watch", async () => {
    const res = await request(app)
      .post("/api/runs/owner/other/42/cancel")
      .send({});
    expect(res.status).toBe(404);
    expect(res.body.error).toContain("not watched");
    expect(mocks.cancelWorkflowRun).not.toHaveBeenCalled();
  });

  it("rejects invalid job ids", async () => {
    const res = await request(app).get("/api/jobs/owner/repo/abc/log");
    expect(res.status).toBe(400);
    expect(mocks.fetchJobLog).not.toHaveBeenCalled();
  });

  it("GET /api/runners returns pools and forces refresh on demand", async () => {
    mocks.getRunners.mockResolvedValue({
      repos: [],
      checkedAt: "2026-12-30T01:00:00Z",
    });
    await request(app).get("/api/runners");
    expect(mocks.getRunners).toHaveBeenLastCalledWith(false);

    const res = await request(app).get("/api/runners?refresh=1");
    expect(res.status).toBe(200);
    expect(mocks.getRunners).toHaveBeenLastCalledWith(true);
  });

  it("GET /api/autoscaling returns config and status", async () => {
    const status = {
      enabled: false,
      intervalSeconds: 30,
      running: false,
      checkedAt: null,
      error: "Autoscaling is disabled",
      pools: [],
    };
    mocks.getAutoscaleStatus.mockReturnValue(status);
    const res = await request(app).get("/api/autoscaling");
    expect(res.status).toBe(200);
    expect(res.body.config).toEqual({
      enabled: false,
      intervalSeconds: 30,
      pools: [],
    });
    expect(res.body.status).toEqual(status);
  });

  it("PUT /api/autoscaling validates and saves policies", async () => {
    const config = {
      enabled: true,
      intervalSeconds: 30,
      pools: [
        {
          repo: "owner/repo",
          label: "ci-checks",
          enabled: true,
          min: 0,
          max: 2,
          idleTimeoutSeconds: 60,
          scaleCommand: "node scale.mjs",
        },
      ],
    };
    mocks.updateConfig.mockResolvedValue(undefined);
    mocks.getAutoscaleStatus.mockReturnValue({
      enabled: true,
      intervalSeconds: 30,
      running: false,
      checkedAt: null,
      error: null,
      pools: [],
    });
    const res = await request(app).put("/api/autoscaling").send(config);
    expect(res.status).toBe(200);
    expect(mocks.updateConfig).toHaveBeenCalledWith({ autoscale: config });
    expect(res.body.config).toEqual(config);
  });

  it("PUT /api/autoscaling rejects invalid or unwatched pools", async () => {
    const invalid = await request(app)
      .put("/api/autoscaling")
      .send({ enabled: true, intervalSeconds: 5, pools: [] });
    expect(invalid.status).toBe(400);
    expect(mocks.updateConfig).not.toHaveBeenCalled();

    const unwatched = await request(app)
      .put("/api/autoscaling")
      .send({
        enabled: true,
        intervalSeconds: 30,
        pools: [
          {
            repo: "owner/other",
            label: "ci-checks",
            enabled: true,
            min: 0,
            max: 1,
            idleTimeoutSeconds: 60,
            scaleCommand: "node scale.mjs",
          },
        ],
      });
    expect(unwatched.status).toBe(400);
    expect(unwatched.body.error).toContain("not watched");
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  it("PUT /api/autoscaling requires JSON and same origin", async () => {
    const plain = await request(app)
      .put("/api/autoscaling")
      .set("Content-Type", "text/plain")
      .send("{}");
    expect(plain.status).toBe(415);

    const crossOrigin = await request(app)
      .put("/api/autoscaling")
      .set("Origin", "http://evil.example")
      .send({ enabled: false, intervalSeconds: 30, pools: [] });
    expect(crossOrigin.status).toBe(403);
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  it("POST /api/autoscaling/reconcile triggers a cycle", async () => {
    const status = {
      enabled: true,
      intervalSeconds: 30,
      running: false,
      checkedAt: "2026-12-30T01:00:00Z",
      error: null,
      pools: [],
    };
    mocks.reconcileAutoscaling.mockResolvedValue(status);
    const res = await request(app).post("/api/autoscaling/reconcile").send({});
    expect(res.status).toBe(200);
    expect(res.body.status).toEqual(status);
    expect(mocks.reconcileAutoscaling).toHaveBeenCalledOnce();
  });
});
