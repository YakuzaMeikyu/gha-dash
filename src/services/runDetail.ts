import type { Octokit } from "@octokit/rest";
import { unzipSync } from "fflate";
import type {
  JobLog,
  RunConclusion,
  RunStatus,
  WorkflowJob,
  WorkflowJobStep,
  WorkflowRunDetail,
} from "../types.js";
import { toWorkflowRun, type ApiWorkflowRun } from "./github.js";

export const MAX_LOG_BYTES = 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const LOG_TEXT_EXTENSIONS = /\.(txt|log)$/i;

interface ApiWorkflowJob {
  id: number;
  run_id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  runner_name?: string | null;
  runner_group_name?: string | null;
  labels?: string[];
  html_url?: string | null;
  steps?: Array<{
    number: number;
    name: string;
    status: string;
    conclusion: string | null;
    started_at?: string | null;
    completed_at?: string | null;
  }>;
}

export function toWorkflowJob(job: ApiWorkflowJob): WorkflowJob {
  const startedAt = job.started_at ?? null;
  const completedAt = job.completed_at ?? null;
  const duration =
    startedAt && completedAt
      ? new Date(completedAt).getTime() - new Date(startedAt).getTime()
      : null;

  const steps: WorkflowJobStep[] = (job.steps ?? []).map((step) => {
    const stepStarted = step.started_at ?? null;
    const stepCompleted = step.completed_at ?? null;
    return {
      number: step.number,
      name: step.name,
      status: (step.status ?? "queued") as RunStatus,
      conclusion: (step.conclusion ?? null) as RunConclusion | null,
      startedAt: stepStarted,
      completedAt: stepCompleted,
      duration:
        stepStarted && stepCompleted
          ? new Date(stepCompleted).getTime() - new Date(stepStarted).getTime()
          : null,
    };
  });

  return {
    id: job.id,
    runId: job.run_id,
    name: job.name,
    status: (job.status ?? "queued") as RunStatus,
    conclusion: (job.conclusion ?? null) as RunConclusion | null,
    startedAt,
    completedAt,
    duration,
    runnerName: job.runner_name ?? null,
    runnerGroupName: job.runner_group_name ?? null,
    labels: job.labels ?? [],
    steps,
    htmlUrl: job.html_url ?? "",
  };
}

/** Fetch a single workflow run with its jobs and steps. */
export async function fetchRunDetail(
  octokit: Octokit,
  owner: string,
  repo: string,
  runId: number,
): Promise<WorkflowRunDetail> {
  const { data: run } = await octokit.actions.getWorkflowRun({
    owner,
    repo,
    run_id: runId,
  });

  const jobs: WorkflowJob[] = [];
  let page = 1;
  while (true) {
    const { data } = await octokit.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: runId,
      per_page: 100,
      page,
    });
    for (const job of data.jobs) jobs.push(toWorkflowJob(job));
    if (data.jobs.length < 100 || page * 100 >= data.total_count) break;
    page++;
  }

  return {
    run: toWorkflowRun(owner, repo, run as unknown as ApiWorkflowRun),
    runAttempt: run.run_attempt ?? 1,
    runStartedAt: run.run_started_at ?? null,
    updatedAt: run.updated_at,
    jobs,
  };
}

/**
 * Concatenate text entries of a GitHub job-log ZIP and cap the returned
 * content so a huge log cannot exhaust memory or the browser.
 */
export function extractLogText(
  zip: Uint8Array,
  maxBytes: number = MAX_LOG_BYTES,
): JobLog {
  const entries = unzipSync(zip, {
    filter: (file) =>
      !file.name.endsWith("/") &&
      (file.originalSize ?? 0) <= MAX_ZIP_ENTRY_BYTES,
  });
  const names = Object.keys(entries).sort();
  const textEntries = names.filter((name) => LOG_TEXT_EXTENSIONS.test(name));
  const selected = textEntries.length > 0 ? textEntries : names;
  if (selected.length === 0) {
    throw new Error("The job log archive did not contain a text log");
  }

  const decoder = new TextDecoder("utf-8");
  const parts = selected.map((name) => decoder.decode(entries[name]));
  const full = parts.join("\n");
  const bytes = Buffer.byteLength(full, "utf-8");
  if (bytes <= maxBytes) return { log: full, truncated: false, bytes };
  const capped = Buffer.from(full, "utf-8")
    .subarray(0, maxBytes)
    .toString("utf-8");
  return { log: capped, truncated: true, bytes };
}

/**
 * Download and decode a job log. GitHub answers with a redirect to a signed
 * blob URL, so follow redirects manually and never forward the API token to
 * another host.
 */
export async function fetchJobLog(
  token: string,
  owner: string,
  repo: string,
  jobId: number,
  options: {
    maxBytes?: number;
    fetchImpl?: typeof fetch;
    apiBaseUrl?: string;
  } = {},
): Promise<JobLog> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const encode = encodeURIComponent;
  const configuredBase =
    options.apiBaseUrl ?? process.env.GITHUB_API_URL?.trim();
  const apiBase = (configuredBase || "https://api.github.com").replace(
    /\/+$/,
    "",
  );
  const apiHost = new URL(apiBase).host;
  let url = `${apiBase}/repos/${encode(owner)}/${encode(repo)}/actions/jobs/${jobId}/logs`;
  let headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "gha-dash",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const res = await fetchImpl(url, { headers, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error("GitHub returned a redirect without a location");
      }
      url = new URL(location, url).toString();
      const target = new URL(url);
      if (target.host !== apiHost) headers = {};
      continue;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const message =
        statusMessage(res.status) ||
        parseApiMessage(body) ||
        `Failed to download job log (HTTP ${res.status})`;
      throw Object.assign(new Error(message), { status: res.status });
    }
    const zip = new Uint8Array(await res.arrayBuffer());
    return extractLogText(zip, options.maxBytes);
  }

  throw new Error("Too many redirects while downloading the job log");
}

function statusMessage(status: number): string {
  if (status === 403) {
    return "Token needs Actions read access to download job logs";
  }
  if (status === 404) return "Job log not found";
  if (status === 410) return "Job log has expired";
  return "";
}

function parseApiMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: string };
    return typeof parsed.message === "string" ? parsed.message : "";
  } catch {
    return "";
  }
}

export async function rerunWorkflow(
  octokit: Octokit,
  owner: string,
  repo: string,
  runId: number,
  failedOnly: boolean,
): Promise<void> {
  if (failedOnly) {
    await octokit.actions.reRunWorkflowFailedJobs({
      owner,
      repo,
      run_id: runId,
    });
  } else {
    await octokit.actions.reRunWorkflow({ owner, repo, run_id: runId });
  }
}

export async function cancelWorkflowRun(
  octokit: Octokit,
  owner: string,
  repo: string,
  runId: number,
): Promise<void> {
  await octokit.actions.cancelWorkflowRun({ owner, repo, run_id: runId });
}

export async function rerunJob(
  octokit: Octokit,
  owner: string,
  repo: string,
  jobId: number,
): Promise<void> {
  await octokit.actions.reRunJobForWorkflowRun({
    owner,
    repo,
    job_id: jobId,
  });
}
