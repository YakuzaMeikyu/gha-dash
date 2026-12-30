import { Octokit } from "@octokit/rest";
import { strToU8, zipSync } from "fflate";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cancelWorkflowRun,
  extractLogText,
  fetchJobLog,
  fetchRunDetail,
  rerunJob,
  rerunWorkflow,
  toWorkflowJob,
} from "../runDetail.js";

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function makeOctokit(): Octokit {
  return new Octokit({ auth: "test-token" });
}

describe("toWorkflowJob", () => {
  it("maps status, runner, labels and step durations", () => {
    const job = toWorkflowJob({
      id: 7,
      run_id: 42,
      name: "checks",
      status: "completed",
      conclusion: "failure",
      started_at: "2026-12-30T02:00:00Z",
      completed_at: "2026-12-30T02:05:00Z",
      runner_name: "runner-1",
      runner_group_name: "Default",
      labels: ["self-hosted", "ci-checks"],
      html_url: "https://github.com/owner/repo/actions/runs/42/job/7",
      steps: [
        {
          number: 1,
          name: "Set up job",
          status: "completed",
          conclusion: "success",
          started_at: "2026-12-30T02:00:00Z",
          completed_at: "2026-12-30T02:00:30Z",
        },
        {
          number: 2,
          name: "npm test",
          status: "in_progress",
          conclusion: null,
          started_at: "2026-12-30T02:00:30Z",
          completed_at: null,
        },
      ],
    });

    expect(job.duration).toBe(300_000);
    expect(job.runnerName).toBe("runner-1");
    expect(job.runnerGroupName).toBe("Default");
    expect(job.labels).toEqual(["self-hosted", "ci-checks"]);
    expect(job.steps).toHaveLength(2);
    expect(job.steps[0]).toMatchObject({
      number: 1,
      name: "Set up job",
      status: "completed",
      conclusion: "success",
      duration: 30_000,
    });
    expect(job.steps[1]).toMatchObject({
      number: 2,
      status: "in_progress",
      conclusion: null,
      duration: null,
    });
  });

  it("leaves duration null while a job has not completed", () => {
    const job = toWorkflowJob({
      id: 8,
      run_id: 42,
      name: "deploy",
      status: "in_progress",
      conclusion: null,
      started_at: "2026-12-30T02:00:00Z",
      completed_at: null,
      html_url: null,
      labels: [],
    });
    expect(job.duration).toBeNull();
    expect(job.steps).toEqual([]);
    expect(job.htmlUrl).toBe("");
  });
});

describe("fetchRunDetail", () => {
  it("fetches the run with all jobs and steps", async () => {
    server.use(
      http.get("https://api.github.com/repos/owner/repo/actions/runs/42", () =>
        HttpResponse.json({
          id: 42,
          run_number: 17,
          run_attempt: 2,
          workflow_id: 100,
          name: "ci-cd",
          head_branch: "main",
          head_sha: "0123456789abcdef",
          status: "completed",
          conclusion: "failure",
          created_at: "2026-12-30T01:00:00Z",
          updated_at: "2026-12-30T01:10:00Z",
          run_started_at: "2026-12-30T01:00:05Z",
          html_url: "https://github.com/owner/repo/actions/runs/42",
          display_title: "fix: tests",
          path: ".github/workflows/ci-cd.yml",
          event: "push",
          actor: { login: "octocat" },
        }),
      ),
      http.get(
        "https://api.github.com/repos/owner/repo/actions/runs/42/jobs",
        () =>
          HttpResponse.json({
            total_count: 2,
            jobs: [
              {
                id: 1,
                run_id: 42,
                name: "checks",
                status: "completed",
                conclusion: "success",
                started_at: "2026-12-30T01:00:00Z",
                completed_at: "2026-12-30T01:02:00Z",
                runner_name: "deploy-runner-1",
                runner_group_name: null,
                labels: ["self-hosted", "ci-checks"],
                html_url: "https://github.com/owner/repo/actions/runs/42/job/1",
                steps: [
                  {
                    number: 1,
                    name: "Run tests",
                    status: "completed",
                    conclusion: "success",
                    started_at: "2026-12-30T01:00:10Z",
                    completed_at: "2026-12-30T01:01:50Z",
                  },
                ],
              },
              {
                id: 2,
                run_id: 42,
                name: "deploy",
                status: "queued",
                conclusion: null,
                labels: ["ci-deploy"],
                html_url: "https://github.com/owner/repo/actions/runs/42/job/2",
                steps: [],
              },
            ],
          }),
      ),
    );

    const detail = await fetchRunDetail(makeOctokit(), "owner", "repo", 42);

    expect(detail.run).toMatchObject({
      runId: 42,
      runNumber: 17,
      workflowName: "ci-cd",
      repo: "owner/repo",
      status: "completed",
      conclusion: "failure",
      event: "push",
      actor: "octocat",
      commitSha: "0123456",
    });
    expect(detail.runAttempt).toBe(2);
    expect(detail.jobs.map((job) => job.name)).toEqual(["checks", "deploy"]);
    expect(detail.jobs[0].steps[0].name).toBe("Run tests");
    expect(detail.jobs[1].labels).toEqual(["ci-deploy"]);
  });

  it("shows running when a job runs even if the run aggregate still says queued", async () => {
    server.use(
      http.get("https://api.github.com/repos/owner/repo/actions/runs/43", () =>
        HttpResponse.json({
          id: 43,
          run_number: 18,
          run_attempt: 1,
          workflow_id: 100,
          head_branch: "main",
          head_sha: "0123456789abcdef",
          status: "queued",
          conclusion: null,
          created_at: "2026-12-30T01:00:00Z",
          updated_at: "2026-12-30T01:02:00Z",
          run_started_at: "2026-12-30T01:00:05Z",
          html_url: "https://github.com/owner/repo/actions/runs/43",
          path: ".github/workflows/ci-cd.yml",
        }),
      ),
      http.get(
        "https://api.github.com/repos/owner/repo/actions/runs/43/jobs",
        () =>
          HttpResponse.json({
            total_count: 2,
            jobs: [
              {
                id: 1,
                run_id: 43,
                name: "checks",
                status: "completed",
                conclusion: "success",
              },
              {
                id: 2,
                run_id: 43,
                name: "deploy",
                status: "in_progress",
                conclusion: null,
              },
            ],
          }),
      ),
    );

    const detail = await fetchRunDetail(makeOctokit(), "owner", "repo", 43);

    expect(detail.run.status).toBe("in_progress");
    expect(detail.jobs[1].status).toBe("in_progress");
  });

  it("shows queued when every unfinished job waits for a runner", async () => {
    server.use(
      http.get("https://api.github.com/repos/owner/repo/actions/runs/44", () =>
        HttpResponse.json({
          id: 44,
          run_number: 19,
          run_attempt: 1,
          workflow_id: 100,
          head_branch: "main",
          head_sha: "0123456789abcdef",
          status: "in_progress",
          conclusion: null,
          created_at: "2026-12-30T01:00:00Z",
          updated_at: "2026-12-30T01:02:00Z",
          run_started_at: "2026-12-30T01:00:05Z",
          html_url: "https://github.com/owner/repo/actions/runs/44",
          path: ".github/workflows/ci-cd.yml",
        }),
      ),
      http.get(
        "https://api.github.com/repos/owner/repo/actions/runs/44/jobs",
        () =>
          HttpResponse.json({
            total_count: 2,
            jobs: [
              {
                id: 1,
                run_id: 44,
                name: "checks",
                status: "completed",
                conclusion: "success",
              },
              {
                id: 2,
                run_id: 44,
                name: "deploy",
                status: "queued",
                conclusion: null,
              },
            ],
          }),
      ),
    );

    const detail = await fetchRunDetail(makeOctokit(), "owner", "repo", 44);

    expect(detail.run.status).toBe("queued");
  });
});

describe("extractLogText", () => {
  it("reads text entries from the log archive", () => {
    const zip = zipSync({
      "job.txt": strToU8("line 1\nline 2\n"),
      "notes.md": strToU8("ignored when txt entries exist"),
    });
    const result = extractLogText(zip);
    expect(result.log).toBe("line 1\nline 2\n");
    expect(result.truncated).toBe(false);
    expect(result.bytes).toBe(14);
  });

  it("joins multiple text entries in archive order", () => {
    const zip = zipSync({
      "1_first.txt": strToU8("first"),
      "2_second.txt": strToU8("second"),
    });
    expect(extractLogText(zip).log).toBe("firstsecond");
  });

  it("uses a non-text entry when there is no text log", () => {
    const zip = zipSync({ output: strToU8("raw output") });
    expect(extractLogText(zip).log).toBe("raw output");
  });

  it("truncates long logs and reports the original byte count", () => {
    const zip = zipSync({ "job.txt": strToU8("hello world") });
    const result = extractLogText(zip, 5);
    expect(result.log).toBe("hello");
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(11);
  });

  it("truncates entries larger than 8 MiB instead of dropping them", () => {
    const big = new Uint8Array(9 * 1024 * 1024);
    big.fill(65);
    const zip = zipSync({ "big.txt": big });
    const result = extractLogText(zip);
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(big.byteLength);
    expect(result.log.length).toBe(1024 * 1024);
  });

  it("reports malformed archives as a controlled error", () => {
    expect(() => extractLogText(new Uint8Array([1, 2, 3, 4]))).toThrow(
      "invalid or empty",
    );
  });

  it("throws when the archive has no entries", () => {
    expect(() => extractLogText(zipSync({}))).toThrow("invalid or empty");
  });
});

describe("fetchJobLog", () => {
  it("follows the redirect to blob storage without the API token", async () => {
    const calls: Array<{
      url: string;
      authorization: string | null;
      redirect: RequestRedirect | undefined;
    }> = [];
    const zip = zipSync({ "1_checks.txt": strToU8("tests passed\n") });
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        authorization: headers.get("authorization"),
        redirect: init?.redirect,
      });
      if (url.startsWith("https://api.github.com/")) {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              "https://pipelines.actions.githubusercontent.com/logs/abc?token=1",
          },
        });
      }
      return new Response(new Blob([new Uint8Array(zip)]), { status: 200 });
    }) as unknown as typeof fetch;

    const log = await fetchJobLog("secret-token", "owner", "repo", 99, {
      fetchImpl,
    });

    expect(log.log).toBe("tests passed\n");
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(
      "https://api.github.com/repos/owner/repo/actions/jobs/99/logs",
    );
    expect(calls[0].authorization).toBe("Bearer secret-token");
    expect(calls[0].redirect).toBe("manual");
    expect(calls[1].url).toBe(
      "https://pipelines.actions.githubusercontent.com/logs/abc?token=1",
    );
    expect(calls[1].authorization).toBeNull();
  });

  it("honours a custom API base URL", async () => {
    const urls: string[] = [];
    const zip = zipSync({ "job.txt": strToU8("ok") });
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(new Blob([new Uint8Array(zip)]), { status: 200 });
    }) as unknown as typeof fetch;

    await fetchJobLog("test-token", "owner", "repo", 5, {
      fetchImpl,
      apiBaseUrl: "http://127.0.0.1:9000/",
    });

    expect(urls).toEqual([
      "http://127.0.0.1:9000/repos/owner/repo/actions/jobs/5/logs",
    ]);
  });

  it("maps a 403 response to an actionable error", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ message: "Resource not accessible" }), {
        status: 403,
      })) as unknown as typeof fetch;

    await expect(
      fetchJobLog("secret-token", "owner", "repo", 99, { fetchImpl }),
    ).rejects.toMatchObject({
      message: "Token needs Actions read access to download job logs",
      status: 403,
    });
  });

  it("reports missing logs", async () => {
    const fetchImpl = (async () =>
      new Response(null, { status: 404 })) as unknown as typeof fetch;

    await expect(
      fetchJobLog("secret-token", "owner", "repo", 99, { fetchImpl }),
    ).rejects.toMatchObject({ message: "Job log not found", status: 404 });
  });

  it("reports expired logs", async () => {
    const fetchImpl = (async () =>
      new Response(null, { status: 410 })) as unknown as typeof fetch;

    await expect(
      fetchJobLog("secret-token", "owner", "repo", 99, { fetchImpl }),
    ).rejects.toMatchObject({ message: "Job log has expired", status: 410 });
  });

  it("drops the token when a redirect downgrades to http", async () => {
    const seen: Array<string | null> = [];
    const zip = zipSync({ "job.txt": strToU8("ok") });
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push(new Headers(init?.headers).get("authorization"));
      if (url.startsWith("https://api.github.com/")) {
        return new Response(null, {
          status: 302,
          headers: { location: "http://api.github.com/logs/plain" },
        });
      }
      return new Response(new Blob([new Uint8Array(zip)]), { status: 200 });
    }) as unknown as typeof fetch;

    await fetchJobLog("secret-token", "owner", "repo", 99, { fetchImpl });

    expect(seen).toEqual(["Bearer secret-token", null]);
  });

  it("refuses non-HTTP redirect targets", async () => {
    const fetchImpl = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "file:///etc/passwd" },
      })) as unknown as typeof fetch;

    await expect(
      fetchJobLog("secret-token", "owner", "repo", 99, { fetchImpl }),
    ).rejects.toThrow("non-HTTP");
  });

  it("rejects archives declared larger than the download limit", async () => {
    const fetchImpl = (async () =>
      new Response(new Uint8Array(0), {
        status: 200,
        headers: { "content-length": String(200 * 1024 * 1024) },
      })) as unknown as typeof fetch;

    await expect(
      fetchJobLog("secret-token", "owner", "repo", 99, { fetchImpl }),
    ).rejects.toMatchObject({ status: 413 });
  });
});

describe("run actions", () => {
  function captureAction(path: string) {
    const calls: Array<{ method: string; url: string }> = [];
    server.use(
      http.all(`https://api.github.com${path}`, ({ request }) => {
        calls.push({ method: request.method, url: request.url });
        return new HttpResponse(null, { status: 201 });
      }),
    );
    return calls;
  }

  it("re-runs all jobs", async () => {
    const calls = captureAction("/repos/owner/repo/actions/runs/42/rerun");
    await rerunWorkflow(makeOctokit(), "owner", "repo", 42, false);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
  });

  it("re-runs failed jobs only", async () => {
    const calls = captureAction(
      "/repos/owner/repo/actions/runs/42/rerun-failed-jobs",
    );
    await rerunWorkflow(makeOctokit(), "owner", "repo", 42, true);
    expect(calls).toHaveLength(1);
  });

  it("cancels a run", async () => {
    const calls = captureAction("/repos/owner/repo/actions/runs/42/cancel");
    await cancelWorkflowRun(makeOctokit(), "owner", "repo", 42);
    expect(calls).toHaveLength(1);
  });

  it("re-runs a single job", async () => {
    const calls = captureAction("/repos/owner/repo/actions/jobs/7/rerun");
    await rerunJob(makeOctokit(), "owner", "repo", 7);
    expect(calls).toHaveLength(1);
  });

  it("surfaces GitHub errors", async () => {
    server.use(
      http.post(
        "https://api.github.com/repos/owner/repo/actions/runs/42/cancel",
        () => HttpResponse.json({ message: "nope" }, { status: 403 }),
      ),
    );
    const handler = vi.fn();
    await cancelWorkflowRun(makeOctokit(), "owner", "repo", 42).catch(handler);
    expect(handler).toHaveBeenCalled();
  });
});
