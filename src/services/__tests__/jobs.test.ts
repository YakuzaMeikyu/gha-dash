import { Octokit } from "@octokit/rest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { fetchActiveJobsForRepo } from "../jobs.js";

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("fetchActiveJobsForRepo", () => {
  it("collects incomplete jobs with labels from active runs only", async () => {
    server.use(
      http.get("https://api.github.com/repos/owner/repo/actions/runs", () =>
        HttpResponse.json({
          total_count: 2,
          workflow_runs: [
            {
              id: 11,
              status: "queued",
              conclusion: null,
              workflow_id: 1,
              head_sha: "abc",
              created_at: "2026-12-30T00:00:00Z",
              updated_at: "2026-12-30T00:00:00Z",
              html_url: "https://github.com/owner/repo/actions/runs/11",
            },
            {
              id: 12,
              status: "in_progress",
              conclusion: null,
              workflow_id: 2,
              head_sha: "def",
              created_at: "2026-12-30T00:00:00Z",
              updated_at: "2026-12-30T00:00:00Z",
              html_url: "https://github.com/owner/repo/actions/runs/12",
            },
          ],
        }),
      ),
      http.get(
        "https://api.github.com/repos/owner/repo/actions/runs/11/jobs",
        () =>
          HttpResponse.json({
            total_count: 2,
            jobs: [
              {
                id: 101,
                run_id: 11,
                name: "deploy",
                status: "queued",
                conclusion: null,
                labels: ["self-hosted", "linux", "ci-checks"],
                started_at: null,
                completed_at: null,
                runner_id: null,
                runner_name: null,
                runner_group_id: null,
                runner_group_name: null,
                steps: [],
                html_url:
                  "https://github.com/owner/repo/actions/runs/11/job/101",
              },
              {
                id: 102,
                run_id: 11,
                name: "done",
                status: "completed",
                conclusion: "success",
                labels: ["self-hosted", "linux", "ci-checks"],
                started_at: null,
                completed_at: null,
                runner_id: null,
                runner_name: null,
                runner_group_id: null,
                runner_group_name: null,
                steps: [],
                html_url:
                  "https://github.com/owner/repo/actions/runs/11/job/102",
              },
            ],
          }),
      ),
      http.get(
        "https://api.github.com/repos/owner/repo/actions/runs/12/jobs",
        () =>
          HttpResponse.json({
            total_count: 1,
            jobs: [
              {
                id: 103,
                run_id: 12,
                name: "checks",
                status: "in_progress",
                conclusion: null,
                labels: ["self-hosted", "linux", "wechat-push-deploy"],
                started_at: "2026-12-30T00:01:00Z",
                completed_at: null,
                runner_id: 2,
                runner_name: "runner-2",
                runner_group_id: null,
                runner_group_name: null,
                steps: [],
                html_url:
                  "https://github.com/owner/repo/actions/runs/12/job/103",
              },
            ],
          }),
      ),
    );

    const jobs = await fetchActiveJobsForRepo(
      new Octokit({ auth: "test-token" }),
      "owner",
      "repo",
    );

    expect(jobs).toEqual([
      {
        id: 101,
        runId: 11,
        name: "deploy",
        status: "queued",
        labels: ["self-hosted", "linux", "ci-checks"],
      },
      {
        id: 103,
        runId: 12,
        name: "checks",
        status: "in_progress",
        labels: ["self-hosted", "linux", "wechat-push-deploy"],
      },
    ]);
  });
});
