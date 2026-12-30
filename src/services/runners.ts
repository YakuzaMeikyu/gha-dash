import type { Octokit } from "@octokit/rest";
import pLimit from "p-limit";
import {
  groupRunnersIntoPools,
  type RepoRunners,
  type RunnerInfo,
  type RunnersResponse,
} from "../types.js";

const RUNNER_API_CONCURRENCY = 10;

interface ApiRunner {
  id: number;
  name: string;
  os: string;
  status: string;
  busy: boolean;
  ephemeral?: boolean;
  version?: string | null;
  labels: Array<{ id?: number; name: string; type?: string }>;
}

export function toRunnerInfo(runner: ApiRunner): RunnerInfo {
  return {
    id: runner.id,
    name: runner.name,
    os: runner.os,
    status: runner.status,
    busy: runner.busy,
    ephemeral: runner.ephemeral ?? false,
    version: runner.version ?? null,
    labels: runner.labels.map((label) => label.name),
  };
}

function emptySummary() {
  return { total: 0, idle: 0, busy: 0, offline: 0 };
}

/**
 * Fetch the self-hosted runners registered for a repository and group them by
 * pool label. Requires admin repository access; the error is reported per repo
 * so one inaccessible repository does not hide the others.
 */
export async function fetchRepoRunners(
  octokit: Octokit,
  owner: string,
  repo: string,
): Promise<RepoRunners> {
  const fullName = `${owner}/${repo}`;
  try {
    const runners: RunnerInfo[] = [];
    let page = 1;
    while (true) {
      const { data } = await octokit.actions.listSelfHostedRunnersForRepo({
        owner,
        repo,
        per_page: 100,
        page,
      });
      for (const runner of data.runners) runners.push(toRunnerInfo(runner));
      if (data.runners.length < 100 || page * 100 >= data.total_count) break;
      page++;
    }

    const { pools, summary } = groupRunnersIntoPools(runners);
    return { repo: fullName, runners, pools, summary, error: null };
  } catch (err) {
    const status = (err as { status?: number }).status;
    const message =
      status === 403
        ? "Reading self-hosted runners needs admin repository access"
        : (err as Error).message;
    return {
      repo: fullName,
      runners: [],
      pools: [],
      summary: emptySummary(),
      error: message,
    };
  }
}

export async function fetchRunnersForRepos(
  octokit: Octokit,
  repos: string[],
): Promise<RunnersResponse> {
  const limit = pLimit(RUNNER_API_CONCURRENCY);
  const results = await Promise.all(
    repos.map((fullName) =>
      limit(() => {
        const [owner, repo] = fullName.split("/");
        return fetchRepoRunners(octokit, owner, repo);
      }),
    ),
  );
  results.sort((a, b) => a.repo.localeCompare(b.repo));
  return { repos: results, checkedAt: new Date().toISOString() };
}
