import { Octokit } from "@octokit/rest";
import { execSync } from "node:child_process";
import pLimit from "p-limit";
import type { RunStatus, WorkflowRun } from "../types.js";
import { resolveRunStatus } from "../types.js";
import { SKIP_ETAG_CACHE_HEADER } from "./etagCache.js";
import { ACTIVE_STATUSES } from "./scheduler.js";

const API_CONCURRENCY = 10;

export function extractToken(): string {
  const envToken =
    process.env.GH_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim() || "";
  if (envToken) return envToken;

  try {
    execSync("which gh", { stdio: "ignore" });
  } catch {
    throw new Error(
      "gh CLI not found. Set GH_TOKEN or GITHUB_TOKEN, or install it from https://cli.github.com/",
    );
  }

  try {
    return execSync("gh auth token", { encoding: "utf-8" }).trim();
  } catch {
    throw new Error(
      "No GitHub token. Set GH_TOKEN or GITHUB_TOKEN, or run: gh auth login",
    );
  }
}

export function getApiBaseUrl(): string {
  return (
    process.env.GITHUB_API_URL?.trim() || "https://api.github.com"
  ).replace(/\/+$/, "");
}

export function createOctokit(token: string): Octokit {
  return new Octokit({ auth: token, baseUrl: getApiBaseUrl() });
}

/**
 * Create the Actions-runs client. Runs are monitoring state, so every request
 * must bypass conditional and intermediary caches; see issue #4.
 */
export function createRunsOctokit(token: string): Octokit {
  const octokit = createOctokit(token);

  octokit.hook.before("request", (options) => {
    const headers = { ...options.headers } as Record<string, string>;
    for (const name of Object.keys(headers)) {
      if (/^(if-none-match|if-modified-since)$/i.test(name)) {
        delete headers[name];
      }
    }
    headers["cache-control"] = "no-cache";
    options.headers = headers as typeof options.headers;
  });

  return octokit;
}

export async function fetchAuthenticatedUser(
  octokit: Octokit,
): Promise<string> {
  const { data } = await octokit.users.getAuthenticated();
  return data.login;
}

export async function fetchUserOrgs(octokit: Octokit): Promise<string[]> {
  const orgs = await octokit.paginate(octokit.orgs.listForAuthenticatedUser, {
    per_page: 100,
  });
  return orgs.map((o) => o.login);
}

export async function fetchUserRepos(
  octokit: Octokit,
  fresh = false,
): Promise<string[]> {
  const repos: string[] = [];
  let page = 1;

  while (true) {
    const { data } = await octokit.repos.listForAuthenticatedUser({
      per_page: 100,
      page,
      affiliation: "owner,organization_member",
      sort: "pushed",
      ...(fresh ? { headers: { [SKIP_ETAG_CACHE_HEADER]: "1" } } : undefined),
    });
    repos.push(...data.map((repo) => repo.full_name));

    if (data.length < 100) break;
    page++;
  }

  return repos;
}

export async function fetchOrgRepos(
  octokit: Octokit,
  org: string,
): Promise<Array<{ fullName: string; description: string | null }>> {
  const repos = await octokit.paginate(octokit.repos.listForOrg, {
    org,
    per_page: 100,
    sort: "pushed",
  });
  return repos.map((r) => ({
    fullName: r.full_name,
    description: r.description ?? null,
  }));
}

export interface RepoMeta {
  defaultBranch: string;
  canPush: boolean;
}

export async function fetchRepoMeta(
  octokit: Octokit,
  owner: string,
  repo: string,
): Promise<RepoMeta> {
  const { data } = await octokit.repos.get({ owner, repo });
  return {
    defaultBranch: data.default_branch,
    canPush: data.permissions?.push ?? false,
  };
}

/**
 * Fetch the set of workflow IDs that currently exist in the repo.
 * Used to filter out runs for deleted workflow files.
 */
export async function fetchActiveWorkflowIds(
  octokit: Octokit,
  owner: string,
  repo: string,
): Promise<Set<number>> {
  const ids = new Set<number>();
  let page = 1;

  // Do not use octokit.paginate here. It mutates response.data while
  // normalizing the workflows collection, which also mutates the ETag hook's
  // cached object and turns later 304 responses into an empty collection.
  while (true) {
    const { data } = await octokit.actions.listRepoWorkflows({
      owner,
      repo,
      per_page: 100,
      page,
    });

    for (const workflow of data.workflows) {
      if (workflow.state === "active") ids.add(workflow.id);
    }

    if (data.workflows.length < 100 || page * 100 >= data.total_count) break;
    page++;
  }

  return ids;
}

export interface ApiWorkflowRun {
  id: number;
  run_number?: number;
  workflow_id: number;
  name?: string | null;
  head_branch?: string | null;
  head_sha: string;
  status?: string | null;
  conclusion?: string | null;
  created_at: string;
  updated_at: string;
  run_started_at?: string | null;
  html_url: string;
  display_title?: string | null;
  path?: string | null;
  event?: string | null;
  actor?: { login?: string | null } | null;
}

/** Map a GitHub API workflow run into the dashboard's run shape. */
export function toWorkflowRun(
  owner: string,
  repo: string,
  run: ApiWorkflowRun,
  resolved?: {
    status?: string | null;
    conclusion?: string | null;
    updatedAt?: string | null;
  },
): WorkflowRun {
  const status = (resolved?.status ??
    run.status ??
    "queued") as WorkflowRun["status"];
  const conclusion = (resolved?.conclusion ??
    run.conclusion ??
    null) as WorkflowRun["conclusion"];
  const updatedAt = resolved?.updatedAt ?? run.updated_at;
  const duration =
    status === "completed" && updatedAt
      ? new Date(updatedAt).getTime() -
        new Date(run.run_started_at ?? run.created_at).getTime()
      : Date.now() - new Date(run.run_started_at ?? run.created_at).getTime();

  // Derive workflow name from path: .github/workflows/build.yml → "build"
  const path = run.path ?? "";
  const fileName =
    path
      .split("/")
      .pop()
      ?.replace(/\.(yml|yaml)$/, "") ?? "";
  const workflowName = fileName || (run.name ?? `Workflow ${run.workflow_id}`);

  return {
    runId: run.id,
    runNumber: typeof run.run_number === "number" ? run.run_number : 0,
    workflowId: run.workflow_id,
    workflowName,
    repo: `${owner}/${repo}`,
    status,
    conclusion,
    branch: run.head_branch ?? "unknown",
    commitSha: run.head_sha.slice(0, 7),
    commitMessage: run.display_title ?? "",
    duration,
    createdAt: run.created_at,
    htmlUrl: run.html_url,
    workflowPath: path,
    startedAt: run.run_started_at ?? run.created_at,
    event: run.event ?? "unknown",
    actor: run.actor?.login ?? null,
  };
}

/**
 * Fetch the statuses of the jobs from the latest attempt of a workflow run.
 * Paginates because matrix workflows can have more jobs than one page.
 */
async function fetchLatestJobStatuses(
  octokit: Octokit,
  owner: string,
  repo: string,
  runId: number,
): Promise<string[]> {
  const statuses: string[] = [];
  let page = 1;

  while (true) {
    const { data } = await octokit.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: runId,
      filter: "latest",
      per_page: 100,
      page,
    });

    for (const job of data.jobs) statuses.push(job.status ?? "queued");

    if (data.jobs.length < 100 || page * 100 >= data.total_count) break;
    page++;
  }

  return statuses;
}

/**
 * Fetch workflow runs for a repo. Returns all active runs (queued, in_progress,
 * waiting, pending, requested) plus the latest completed run per workflow. If
 * activeWorkflowIds is provided, filters out runs for deleted/disabled workflows.
 */
export async function fetchWorkflowRuns(
  runsOctokit: Octokit,
  owner: string,
  repo: string,
  activeWorkflowIds?: Set<number>,
): Promise<WorkflowRun[]> {
  // This endpoint has served stale queued/in_progress bodies under conditional
  // requests. Callers pass the dedicated client that has no ETag hook.
  const { data } = await runsOctokit.actions.listWorkflowRunsForRepo({
    owner,
    repo,
    per_page: 100,
  });

  // GitHub's workflow-run and check-suite aggregates both lag the jobs they
  // describe: a run can still say queued while one of its jobs is running, and
  // a suite can say in_progress while every job waits for a runner. Resolve
  // active runs from their latest jobs; consult the check suite when those jobs
  // have all finished (for the run conclusion) or when jobs cannot be read.
  // Fall back to the workflow-run response on any API failure.
  const apiLimit = pLimit(API_CONCURRENCY);
  const resolvedRuns = await Promise.all(
    data.workflow_runs.map(async (run) => {
      let status = (run.status ?? "queued") as RunStatus;
      let conclusion = run.conclusion ?? null;
      let updatedAt = run.updated_at;

      if (ACTIVE_STATUSES.has(status)) {
        let jobStatuses: string[] = [];
        try {
          jobStatuses = await apiLimit(() =>
            fetchLatestJobStatuses(runsOctokit, owner, repo, run.id),
          );
        } catch {
          // Restricted tokens may not be able to list jobs; fall back below.
        }

        const hasActiveJob =
          jobStatuses.length > 0 &&
          !jobStatuses.every((jobStatus) => jobStatus === "completed");

        if (hasActiveJob) {
          status = resolveRunStatus(status, jobStatuses);
        } else {
          const checkSuiteId = run.check_suite_id;
          if (checkSuiteId) {
            try {
              const { data: suite } = await apiLimit(() =>
                runsOctokit.checks.getSuite({
                  owner,
                  repo,
                  check_suite_id: checkSuiteId,
                }),
              );
              status = (suite.status ?? status) as RunStatus;
              conclusion = suite.conclusion ?? conclusion;
              updatedAt = suite.updated_at ?? updatedAt;
            } catch {
              // The Actions read permission may not include check-suite access.
            }
          }
          status = resolveRunStatus(status, jobStatuses);
        }
      }

      return { run, status, conclusion, updatedAt };
    }),
  );

  // Keep all active runs + latest completed run per workflow.
  // Runs are sorted newest-first by the API.
  const results: WorkflowRun[] = [];
  const seenCompleted = new Set<number>();

  for (const { run, status, conclusion, updatedAt } of resolvedRuns) {
    // Skip deleted/disabled workflows
    if (activeWorkflowIds && !activeWorkflowIds.has(run.workflow_id)) continue;

    const isActive = ACTIVE_STATUSES.has(status ?? "");

    // For completed runs, keep only the latest per workflow
    if (!isActive) {
      if (seenCompleted.has(run.workflow_id)) continue;
      seenCompleted.add(run.workflow_id);
    }

    results.push(
      toWorkflowRun(owner, repo, run, { status, conclusion, updatedAt }),
    );
  }

  return results;
}

export interface FetchResult {
  runs: Map<string, WorkflowRun[]>;
  canPush: Map<string, boolean>;
  errors: Map<string, string>;
  /** Branches discovered during this fetch (to persist to config) */
  discoveredBranches: Record<string, string>;
  /**
   * Active workflow IDs per repo. Captured during the full refresh so that
   * subsequent active polls (refreshRepoActive) can filter out runs for
   * deleted workflows without re-fetching the workflow list.
   */
  workflowIds: Map<string, Set<number>>;
}

/**
 * Fetch runs for repos in parallel, capped at API_CONCURRENCY.
 * In steady state, each repo costs 1 baseline counted API call: one uncached
 * actions/runs request. Each active run adds one uncached jobs request so
 * queued and running runs stay distinct, plus a check-suite request when its
 * jobs finish or are unavailable. Repo metadata and active workflows use
 * conditional requests. The panel only calls Actions and repository metadata
 * endpoints; it never calls Pull requests or Issues APIs.
 * If maxRepos is set, only fetches that many repos (for budget throttling).
 */
export async function fetchAllRuns(
  octokit: Octokit,
  runsOctokit: Octokit,
  repos: string[],
  cachedBranches: Record<string, string>,
  maxRepos?: number,
): Promise<FetchResult> {
  const limit = pLimit(API_CONCURRENCY);
  const runs = new Map<string, WorkflowRun[]>();
  const canPush = new Map<string, boolean>();
  const errors = new Map<string, string>();
  const discoveredBranches: Record<string, string> = {};
  const workflowIds = new Map<string, Set<number>>();

  // If budget-limited, take a subset. Rotate by using a time-based offset
  // so different repos get refreshed each cycle.
  let reposToFetch = repos;
  if (maxRepos !== undefined && maxRepos < repos.length) {
    const offset = Math.floor(Date.now() / 1000) % repos.length;
    reposToFetch = [];
    for (let i = 0; i < maxRepos; i++) {
      reposToFetch.push(repos[(offset + i) % repos.length]);
    }
  }

  await Promise.all(
    reposToFetch.map((fullName) =>
      limit(async () => {
        const [owner, repo] = fullName.split("/");
        try {
          const meta = await fetchRepoMeta(octokit, owner, repo);
          if (!cachedBranches[fullName]) {
            discoveredBranches[fullName] = meta.defaultBranch;
          }

          const activeIds = await fetchActiveWorkflowIds(octokit, owner, repo);
          const result = await fetchWorkflowRuns(
            runsOctokit,
            owner,
            repo,
            activeIds,
          );
          runs.set(fullName, result);
          canPush.set(fullName, meta.canPush);
          workflowIds.set(fullName, activeIds);
        } catch (err) {
          errors.set(fullName, (err as Error).message);
        }
      }),
    ),
  );

  return { runs, canPush, errors, discoveredBranches, workflowIds };
}

export async function fetchRateLimit(
  octokit: Octokit,
): Promise<{ remaining: number; limit: number }> {
  // GitHub sends `Cache-Control: no-cache` and no ETag on /rate_limit (the
  // body is volatile by definition). Skip the ETag cache so this doesn't
  // pollute the noEtagResponses counter or attempt to cache an uncacheable
  // response. /rate_limit is also exempt from quota, so caching would be
  // pointless even if it were possible.
  const { data } = await octokit.rateLimit.get({
    headers: { [SKIP_ETAG_CACHE_HEADER]: "1" },
  });
  return { remaining: data.rate.remaining, limit: data.rate.limit };
}
