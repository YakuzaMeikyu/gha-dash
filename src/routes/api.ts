import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { parseAutoscaleConfig } from "../services/autoscaler.js";
import { dispatchWorkflow, getDispatchInfo } from "../services/dispatch.js";
import {
  cancelWorkflowRun,
  fetchJobLog,
  fetchRunDetail,
  rerunJob,
  rerunWorkflow,
} from "../services/runDetail.js";
import { groupRunsByRepo } from "../services/workflows.js";
import {
  getAppState,
  getAutoscaleStatus,
  getRunners,
  reconcileAutoscaling,
  refreshAvailableRepos,
  refreshing,
  refreshRepo,
  refreshRuns,
  stateEvents,
  updateConfig,
} from "../state.js";
import {
  defaultAutoscaleConfig,
  type AutoscaleConfig,
  type CacheEntry,
  type WorkflowRun,
} from "../types.js";

export function apiRoutes(): Router {
  const router = Router();

  router.get("/workflows", (_req, res) => {
    const state = getAppState();
    const groups = groupRunsByRepo(state);
    const errors = groups
      .filter((g) => g.error)
      .map((g) => ({ repo: g.repo, message: g.error! }));

    res.json({
      groups,
      errors,
      rateLimit: state.rateLimit,
    });
  });

  router.get("/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    res.write(
      `data: ${JSON.stringify({ type: "refreshing", refreshing })}\n\n`,
    );

    const onRefreshed = () => {
      res.write(`data: ${JSON.stringify({ type: "refreshed" })}\n\n`);
    };

    stateEvents.on("refreshed", onRefreshed);
    req.on("close", () => {
      stateEvents.off("refreshed", onRefreshed);
    });
  });

  router.get("/config", (_req, res) => {
    const state = getAppState();
    res.json(state.config);
  });

  router.post("/config/repos/refresh", async (_req, res, next) => {
    try {
      await refreshAvailableRepos();
      res.json(getAppState().config);
    } catch (err) {
      next(err);
    }
  });

  router.put("/config", async (req, res, next) => {
    try {
      const body = req.body;
      let autoscale: AutoscaleConfig | undefined;
      if (body.autoscale !== undefined) {
        const parsed = validateAutoscaleConfig(body.autoscale);
        if ("error" in parsed) {
          res.status(400).json(parsed);
          return;
        }
        autoscale = parsed.config;
      }

      await updateConfig({
        ...(body.repos !== undefined && { repos: body.repos }),
        ...(body.refreshInterval !== undefined && {
          refreshInterval: Number(body.refreshInterval),
        }),
        ...(body.rateLimitFloor !== undefined && {
          rateLimitFloor: Number(body.rateLimitFloor),
        }),
        ...(body.rateBudgetPct !== undefined && {
          rateBudgetPct: Number(body.rateBudgetPct),
        }),
        ...(body.port !== undefined && { port: Number(body.port) }),
        ...(body.hiddenWorkflows !== undefined && {
          hiddenWorkflows: body.hiddenWorkflows,
        }),
        ...(autoscale !== undefined && { autoscale }),
      });

      await refreshRuns();
      const state = getAppState();
      res.json(state.config);
    } catch (err) {
      next(err);
    }
  });

  router.post("/refresh", async (_req, res, next) => {
    try {
      await refreshRuns();
      const state = getAppState();
      const groups = groupRunsByRepo(state);
      const errors = groups
        .filter((g) => g.error)
        .map((g) => ({ repo: g.repo, message: g.error! }));

      res.json({ groups, errors, rateLimit: state.rateLimit });
    } catch (err) {
      next(err);
    }
  });

  router.post("/refresh/:owner/:repo", async (req, res, next) => {
    try {
      const fullName = `${req.params.owner}/${req.params.repo}`;
      await refreshRepo(fullName);

      const state = getAppState();
      const groups = groupRunsByRepo(state);
      const errors = groups
        .filter((g) => g.error)
        .map((g) => ({ repo: g.repo, message: g.error! }));

      res.json({ groups, errors, rateLimit: state.rateLimit });
    } catch (err) {
      next(err);
    }
  });

  router.get("/dispatch/:owner/:repo/:id", async (req, res, next) => {
    try {
      const { owner, repo, id } = req.params;
      const workflowId = parseInt(id, 10);
      const state = getAppState();

      const run = findRun(owner, repo, workflowId);
      if (!run) {
        res.status(404).json({ error: "Workflow not found" });
        return;
      }

      const info = await getDispatchInfo(
        state.octokit,
        owner,
        repo,
        workflowId,
        run.workflowPath,
      );

      if (!info) {
        res
          .status(400)
          .json({ error: "This workflow does not support manual dispatch" });
        return;
      }

      res.json({
        ...info,
        defaultBranch: run.branch,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/dispatch/:owner/:repo/:id",
    requireJson,
    requireSameOrigin,
    async (req: Request, res: Response) => {
      try {
        const owner = String(req.params.owner);
        const repo = String(req.params.repo);
        if (!ensureWatchedRepo(res, owner, repo)) return;
        const workflowId = parseInt(String(req.params.id), 10);
        const state = getAppState();

        const ref = req.body.ref ?? "main";
        const inputs: Record<string, string> = {};

        for (const [key, value] of Object.entries(req.body)) {
          if (key !== "ref" && typeof value === "string") {
            inputs[key] = value;
          }
        }

        const run = findRun(owner, repo, workflowId);
        if (run) {
          const info = await getDispatchInfo(
            state.octokit,
            owner,
            repo,
            workflowId,
            run.workflowPath,
          );
          if (info) {
            for (const input of info.inputs) {
              if (input.type === "boolean" && !(input.name in inputs)) {
                inputs[input.name] = "false";
              }
            }
          }
        }

        await dispatchWorkflow(
          state.octokit,
          owner,
          repo,
          workflowId,
          ref,
          inputs,
        );

        res.json({
          success: true,
          message: "Workflow dispatched successfully",
          runUrl: `https://github.com/${owner}/${repo}/actions`,
        });
      } catch (err) {
        const status = (err as { status?: number }).status;
        let message = (err as Error).message;

        if (status === 403) {
          message = "You don't have permission to dispatch this workflow";
        } else if (status === 422) {
          message = `Validation error: ${message}`;
        }

        res.status(status ?? 500).json({ success: false, message });
      }
    },
  );

  router.get("/runs/:owner/:repo/:runId", async (req, res) => {
    const runId = parseId(req.params.runId);
    if (!runId) {
      res.status(400).json({ error: "Invalid run id" });
      return;
    }
    try {
      const state = getAppState();
      const detail = await fetchRunDetail(
        state.runsOctokit,
        req.params.owner,
        req.params.repo,
        runId,
      );
      res.json(detail);
    } catch (err) {
      sendGitHubError(res, err);
    }
  });

  router.post(
    "/runs/:owner/:repo/:runId/rerun",
    requireJson,
    requireSameOrigin,
    async (req: Request, res: Response) => {
      const runId = parseId(String(req.params.runId));
      if (!runId) {
        res.status(400).json({ error: "Invalid run id" });
        return;
      }
      const owner = String(req.params.owner);
      const repo = String(req.params.repo);
      if (!ensureWatchedRepo(res, owner, repo)) return;
      const failedOnly = req.body?.failedOnly === true;
      try {
        const state = getAppState();
        await rerunWorkflow(state.octokit, owner, repo, runId, failedOnly);
        void refreshRepo(`${owner}/${repo}`).catch(() => {});
        res.json({
          ok: true,
          message: failedOnly
            ? "Re-running failed jobs"
            : "Re-running all jobs",
        });
      } catch (err) {
        sendGitHubError(res, err);
      }
    },
  );

  router.post(
    "/runs/:owner/:repo/:runId/cancel",
    requireJson,
    requireSameOrigin,
    async (req: Request, res: Response) => {
      const runId = parseId(String(req.params.runId));
      if (!runId) {
        res.status(400).json({ error: "Invalid run id" });
        return;
      }
      const owner = String(req.params.owner);
      const repo = String(req.params.repo);
      if (!ensureWatchedRepo(res, owner, repo)) return;
      try {
        const state = getAppState();
        await cancelWorkflowRun(state.octokit, owner, repo, runId);
        void refreshRepo(`${owner}/${repo}`).catch(() => {});
        res.json({ ok: true, message: "Cancelling run" });
      } catch (err) {
        sendGitHubError(res, err);
      }
    },
  );

  router.post(
    "/jobs/:owner/:repo/:jobId/rerun",
    requireJson,
    requireSameOrigin,
    async (req: Request, res: Response) => {
      const jobId = parseId(String(req.params.jobId));
      if (!jobId) {
        res.status(400).json({ error: "Invalid job id" });
        return;
      }
      const owner = String(req.params.owner);
      const repo = String(req.params.repo);
      if (!ensureWatchedRepo(res, owner, repo)) return;
      try {
        const state = getAppState();
        await rerunJob(state.octokit, owner, repo, jobId);
        void refreshRepo(`${owner}/${repo}`).catch(() => {});
        res.json({ ok: true, message: "Re-running job" });
      } catch (err) {
        sendGitHubError(res, err);
      }
    },
  );

  router.get("/jobs/:owner/:repo/:jobId/log", async (req, res) => {
    const jobId = parseId(req.params.jobId);
    if (!jobId) {
      res.status(400).json({ error: "Invalid job id" });
      return;
    }
    try {
      const state = getAppState();
      const log = await fetchJobLog(
        state.token,
        req.params.owner,
        req.params.repo,
        jobId,
      );
      res.json(log);
    } catch (err) {
      sendGitHubError(res, err);
    }
  });

  router.get("/runners", async (req, res) => {
    try {
      const data = await getRunners(req.query.refresh === "1");
      res.json(data);
    } catch (err) {
      sendGitHubError(res, err);
    }
  });

  router.get("/autoscaling", (_req, res) => {
    const state = getAppState();
    res.json({
      config: state.config.autoscale ?? defaultAutoscaleConfig,
      status: getAutoscaleStatus(),
    });
  });

  router.put(
    "/autoscaling",
    requireJson,
    requireSameOrigin,
    async (req, res, next) => {
      try {
        const parsed = validateAutoscaleConfig(req.body);
        if ("error" in parsed) {
          res.status(400).json(parsed);
          return;
        }
        await updateConfig({ autoscale: parsed.config });
        res.json({
          config: parsed.config,
          status: getAutoscaleStatus(),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/autoscaling/reconcile",
    requireJson,
    requireSameOrigin,
    async (_req, res, next) => {
      try {
        const status = await reconcileAutoscaling();
        res.json({ status });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function requireJson(req: Request, res: Response, next: NextFunction): void {
  if (!req.is("application/json")) {
    res
      .status(415)
      .json({ error: "Content-Type application/json is required" });
    return;
  }
  next();
}

function requireSameOrigin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const origin = req.headers.origin;
  if (origin) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      res.status(403).json({ error: "Invalid Origin header" });
      return;
    }
    if (parsed.host !== req.headers.host) {
      res.status(403).json({ error: "Cross-origin requests are not allowed" });
      return;
    }
  }
  next();
}

function ensureWatchedRepo(
  res: Response,
  owner: string,
  repo: string,
): boolean {
  const repos = getAppState().config.repos;
  if (repos.length > 0 && !repos.includes(`${owner}/${repo}`)) {
    res.status(404).json({ error: "Repository is not watched by this panel" });
    return false;
  }
  return true;
}

function sendGitHubError(res: Response, err: unknown): void {
  const status = (err as { status?: number }).status;
  let message = (err as Error).message || "Request failed";
  if (status === 403) {
    message =
      "Permission denied: the GitHub token lacks the required Actions access";
  } else if (status === 404) {
    message = "Not found on GitHub";
  } else if (status === 422) {
    message = `Validation error: ${message}`;
  }
  const code = status && status >= 400 && status < 600 ? status : 500;
  res.status(code).json({ error: message });
}

function validateAutoscaleConfig(
  raw: unknown,
): { config: AutoscaleConfig } | { error: string; details?: string[] } {
  const parsed = parseAutoscaleConfig(raw);
  if (!parsed.config) {
    return {
      error: "Invalid autoscaling configuration",
      details: parsed.errors,
    };
  }
  const watchedRepos = getAppState().config.repos;
  const unwatched = parsed.config.pools.find(
    (pool) => watchedRepos.length > 0 && !watchedRepos.includes(pool.repo),
  );
  if (unwatched) {
    return { error: `Pool repository is not watched: ${unwatched.repo}` };
  }
  return { config: parsed.config };
}

function findRun(
  owner: string,
  repo: string,
  workflowId: number,
): WorkflowRun | undefined {
  const state = getAppState();
  const fullName = `${owner}/${repo}`;
  const entry = state.cache.get(fullName) as
    CacheEntry<WorkflowRun[]> | undefined;
  if (!entry) return undefined;
  return entry.data.find((r) => r.workflowId === workflowId);
}
