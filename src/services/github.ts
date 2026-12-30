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

export async function fetchActiveWorkflowIds(
  octokit: Octokit,
  owner: string,
  repo: string,
): Promise<Set<number>> {
  const ids = new Set<number>();
  let page = 1;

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

export async function fetchWorkflowRuns(
  runsOctokit: Octokit,
  owner: string,
  repo: string,
  activeWorkflowIds?: Set<number>,
): Promise<WorkflowRun[]> {
  const { data } = await runsOctokit.actions.listWorkflowRunsForRepo({
    owner,
    repo,
    per_page: 100,
  });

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
          updatedAt = run.updated_at;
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
              updatedAt = run.updated_at;
            }
          }
          status = resolveRunStatus(status, jobStatuses);
        }
      }

      return { run, status, conclusion, updatedAt };
    }),
  );

  const results: WorkflowRun[] = [];
  const seenCompleted = new Set<number>();

  for (const { run, status, conclusion, updatedAt } of resolvedRuns) {
    if (activeWorkflowIds && !activeWorkflowIds.has(run.workflow_id)) continue;

    const isActive = ACTIVE_STATUSES.has(status ?? "");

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

  discoveredBranches: Record<string, string>;

  workflowIds: Map<string, Set<number>>;
}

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
  const { data } = await octokit.rateLimit.get({
    headers: { [SKIP_ETAG_CACHE_HEADER]: "1" },
  });
  return { remaining: data.rate.remaining, limit: data.rate.limit };
}
