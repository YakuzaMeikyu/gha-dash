import type { Octokit } from "@octokit/rest";
import { Unzip, UnzipInflate, type UnzipFile } from "fflate";
import type {
  JobLog,
  RunConclusion,
  RunStatus,
  WorkflowJob,
  WorkflowJobStep,
  WorkflowRunDetail,
} from "../types.js";
import { resolveRunStatus } from "../types.js";
import { toWorkflowRun, type ApiWorkflowRun } from "./github.js";

export const MAX_LOG_BYTES = 1024 * 1024;
const MAX_COMPRESSED_LOG_BYTES = 64 * 1024 * 1024;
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

  const mappedRun = toWorkflowRun(
    owner,
    repo,
    run as unknown as ApiWorkflowRun,
  );
  mappedRun.status = resolveRunStatus(
    mappedRun.status,
    jobs.map((job) => job.status),
  );

  return {
    run: mappedRun,
    runAttempt: run.run_attempt ?? 1,
    runStartedAt: run.run_started_at ?? null,
    updatedAt: run.updated_at,
    jobs,
  };
}

/**
 * Decode a GitHub job-log ZIP while streaming its entries, keeping at most
 * `maxBytes` of the log in memory. Text entries win over any other entry (the
 * first non-directory entry is used as a fallback), and logs larger than the
 * cap are reported as truncated rather than dropped.
 */
export function extractLogText(
  zip: Uint8Array,
  maxBytes: number = MAX_LOG_BYTES,
): JobLog {
  const chunks: Uint8Array[] = [];
  let collected = 0;
  let totalBytes = 0;
  let truncated = false;
  let hasText = false;
  let fallbackActive = false;
  let opened = 0;
  let failure: Error | null = null;

  const reset = () => {
    chunks.length = 0;
    collected = 0;
    totalBytes = 0;
    truncated = false;
  };

  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.onfile = (file: UnzipFile) => {
    if (failure || file.name.endsWith("/")) return;
    const isText = LOG_TEXT_EXTENSIONS.test(file.name);
    if (hasText && !isText) return;
    if (!isText && fallbackActive) return;
    opened++;
    if (isText) {
      if (fallbackActive) reset();
      hasText = true;
      fallbackActive = false;
    } else {
      fallbackActive = true;
    }
    file.ondata = (err, chunk) => {
      if (err) {
        failure = failure ?? err;
        return;
      }
      if (chunk.length === 0) return;
      totalBytes += chunk.length;
      if (collected < maxBytes) {
        const take = Math.min(chunk.length, maxBytes - collected);
        chunks.push(chunk.slice(0, take));
        collected += take;
        if (take < chunk.length) truncated = true;
      } else {
        truncated = true;
      }
    };
    file.start();
  };

  try {
    unzip.push(zip, true);
  } catch (err) {
    failure = failure ?? (err as Error);
  }
  if (failure) {
    throw new Error(`Could not read the job log archive: ${failure.message}`);
  }
  if (opened === 0) {
    throw new Error("The job log archive is invalid or empty");
  }

  const all = new Uint8Array(collected);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  const decoder = new TextDecoder("utf-8");
  const log = truncated
    ? decoder.decode(all, { stream: true })
    : decoder.decode(all);
  return { log, truncated, bytes: totalBytes };
}

async function readBoundedBytes(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const tooLarge = () =>
    Object.assign(
      new Error("The job log archive is larger than the 64 MiB download limit"),
      { status: 413 },
    );
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw tooLarge();
    return bytes;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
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
  const apiOrigin = new URL(apiBase).origin;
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
      const target = new URL(location, url);
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        throw new Error("Refusing to follow a non-HTTP job log redirect");
      }
      if (target.origin !== apiOrigin) headers = {};
      url = target.toString();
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
    const zip = await readBoundedBytes(res, MAX_COMPRESSED_LOG_BYTES);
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
