import type { Octokit } from "@octokit/rest";
import pLimit from "p-limit";
import { ACTIVE_STATUSES } from "./scheduler.js";

const JOB_API_CONCURRENCY = 10;

export interface ActiveJob {
  id: number;
  runId: number;
  name: string;
  status: string;
  labels: string[];
}

export async function fetchActiveJobsForRepo(
  runsOctokit: Octokit,
  owner: string,
  repo: string,
): Promise<ActiveJob[]> {
  const { data } = await runsOctokit.actions.listWorkflowRunsForRepo({
    owner,
    repo,
    per_page: 100,
  });
  const activeRuns = data.workflow_runs.filter((run) =>
    ACTIVE_STATUSES.has(run.status ?? ""),
  );
  const limit = pLimit(JOB_API_CONCURRENCY);
  const nested = await Promise.all(
    activeRuns.map((run) =>
      limit(async () => {
        const jobs: ActiveJob[] = [];
        let page = 1;
        while (true) {
          const { data: jobData } =
            await runsOctokit.actions.listJobsForWorkflowRun({
              owner,
              repo,
              run_id: run.id,
              per_page: 100,
              page,
              filter: "latest",
            });
          for (const job of jobData.jobs) {
            if (job.status === "completed") continue;
            jobs.push({
              id: job.id,
              runId: run.id,
              name: job.name,
              status: job.status ?? "queued",
              labels: job.labels ?? [],
            });
          }
          if (jobData.jobs.length < 100 || page * 100 >= jobData.total_count) {
            break;
          }
          page++;
        }
        return jobs;
      }),
    ),
  );
  return nested.flat();
}
