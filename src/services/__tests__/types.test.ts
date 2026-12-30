import { describe, expect, it } from "vitest";
import type { RunnerInfo, WorkflowRun } from "../../types.js";
import {
  displayStatus,
  formatDuration,
  formatStatusLabel,
  groupRunnersIntoPools,
  normalizeCachedRun,
  poolLabels,
  relativeTime,
  resolveRunStatus,
  runIdFromHtmlUrl,
  runnerBelongsToInstance,
  runnerInstanceLabel,
} from "../../types.js";

describe("formatDuration", () => {
  it("formats seconds only", () => {
    expect(formatDuration(5_000)).toBe("5s");
    expect(formatDuration(45_000)).toBe("45s");
  });

  it("formats minutes and seconds", () => {
    expect(formatDuration(90_000)).toBe("1m 30s");
    expect(formatDuration(150_000)).toBe("2m 30s");
  });

  it("formats hours, minutes, and seconds", () => {
    expect(formatDuration(3_661_000)).toBe("1h 1m 1s");
    expect(formatDuration(7_200_000)).toBe("2h 0m 0s");
  });

  it("formats zero", () => {
    expect(formatDuration(0)).toBe("0s");
  });
});

describe("relativeTime", () => {
  it("formats seconds ago", () => {
    const now = new Date(Date.now() - 30_000).toISOString();
    expect(relativeTime(now)).toBe("30s ago");
  });

  it("formats minutes ago", () => {
    const now = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(relativeTime(now)).toBe("5m ago");
  });

  it("formats hours ago", () => {
    const now = new Date(Date.now() - 3 * 3_600_000).toISOString();
    expect(relativeTime(now)).toBe("3h ago");
  });

  it("formats days ago", () => {
    const now = new Date(Date.now() - 2 * 86_400_000).toISOString();
    expect(relativeTime(now)).toBe("2d ago");
  });
});

describe("displayStatus", () => {
  const run = (status: string, conclusion: string | null) =>
    ({ status, conclusion }) as WorkflowRun;

  it("shows conclusion for completed runs", () => {
    expect(displayStatus(run("completed", "success"))).toBe("success");
    expect(displayStatus(run("completed", "failure"))).toBe("failure");
  });

  it("shows status for in-progress runs", () => {
    expect(displayStatus(run("in_progress", null))).toBe("in_progress");
    expect(displayStatus(run("queued", null))).toBe("queued");
  });

  it("shows status for pending runs", () => {
    expect(displayStatus(run("pending", null))).toBe("pending");
    expect(displayStatus(run("requested", null))).toBe("requested");
  });

  it("shows all documented conclusions for completed runs", () => {
    expect(displayStatus(run("completed", "action_required"))).toBe(
      "action_required",
    );
    expect(displayStatus(run("completed", "startup_failure"))).toBe(
      "startup_failure",
    );
    expect(displayStatus(run("completed", "neutral"))).toBe("neutral");
    expect(displayStatus(run("completed", "stale"))).toBe("stale");
  });
});

describe("formatStatusLabel", () => {
  it("capitalizes single-word statuses", () => {
    expect(formatStatusLabel("success")).toBe("Success");
    expect(formatStatusLabel("failure")).toBe("Failure");
    expect(formatStatusLabel("queued")).toBe("Queued");
  });

  it("labels in-progress runs as running", () => {
    expect(formatStatusLabel("in_progress")).toBe("Running");
  });

  it("turns underscore tokens into sentence-case labels", () => {
    expect(formatStatusLabel("action_required")).toBe("Action required");
    expect(formatStatusLabel("timed_out")).toBe("Timed out");
    expect(formatStatusLabel("startup_failure")).toBe("Startup failure");
  });

  it("handles empty input", () => {
    expect(formatStatusLabel("")).toBe("");
  });
});

describe("resolveRunStatus", () => {
  it("reports in_progress as soon as one job runs", () => {
    expect(
      resolveRunStatus("queued", ["completed", "in_progress", "queued"]),
    ).toBe("in_progress");
    expect(resolveRunStatus("pending", ["in_progress"])).toBe("in_progress");
  });

  it("reports queued while every unfinished job waits for a runner", () => {
    expect(resolveRunStatus("in_progress", ["completed", "queued"])).toBe(
      "queued",
    );
    expect(resolveRunStatus("queued", ["queued", "queued"])).toBe("queued");
  });

  it("keeps approval states until a job actually runs", () => {
    expect(resolveRunStatus("waiting", ["waiting", "queued"])).toBe("waiting");
    expect(resolveRunStatus("pending", ["queued"])).toBe("pending");
    expect(resolveRunStatus("requested", ["queued"])).toBe("requested");
    expect(resolveRunStatus("in_progress", ["completed", "waiting"])).toBe(
      "waiting",
    );
  });

  it("keeps completed runs and runs without job data unchanged", () => {
    expect(resolveRunStatus("completed", ["in_progress"])).toBe("completed");
    expect(resolveRunStatus("queued", [])).toBe("queued");
    expect(resolveRunStatus("in_progress", ["completed", "completed"])).toBe(
      "in_progress",
    );
  });
});

describe("legacy cache normalization", () => {
  const legacyRun = {
    workflowId: 100,
    workflowName: "ci",
    repo: "owner/repo",
    status: "completed",
    conclusion: "success",
    branch: "main",
    commitSha: "abc1234",
    commitMessage: "test",
    duration: 60_000,
    createdAt: "2026-12-30T01:00:00Z",
    htmlUrl: "https://github.com/owner/repo/actions/runs/42",
    workflowPath: ".github/workflows/ci.yml",
    startedAt: "2026-12-30T01:00:00Z",
  } as unknown as WorkflowRun;

  it("derives the run id from the GitHub run URL", () => {
    expect(runIdFromHtmlUrl(legacyRun.htmlUrl)).toBe(42);
    expect(runIdFromHtmlUrl("https://github.com/owner/repo/actions")).toBe(0);
    expect(runIdFromHtmlUrl(undefined)).toBe(0);
  });

  it("fills runId, runNumber, event and actor on runs from an older cache", () => {
    const normalized = normalizeCachedRun(legacyRun);
    expect(normalized).toMatchObject({
      runId: 42,
      runNumber: 0,
      event: "unknown",
      actor: null,
    });
    expect(normalized.htmlUrl).toBe(legacyRun.htmlUrl);
  });

  it("keeps a complete run object untouched", () => {
    const complete: WorkflowRun = {
      ...legacyRun,
      runId: 42,
      runNumber: 17,
      event: "push",
      actor: "octocat",
    };
    expect(normalizeCachedRun(complete)).toBe(complete);
  });

  it("uses zero when no run id can be derived", () => {
    const normalized = normalizeCachedRun({
      ...legacyRun,
      htmlUrl: "https://github.com/owner/repo/actions",
    });
    expect(normalized.runId).toBe(0);
  });
});

describe("runner instance labels", () => {
  function runner(id: number, labels: string[]): RunnerInfo {
    return {
      id,
      name: `runner-${id}`,
      os: "Linux",
      status: "online",
      busy: false,
      ephemeral: false,
      version: null,
      labels,
    };
  }

  it("builds a normalized instance label and matches runners by it", () => {
    expect(runnerInstanceLabel("Machine-A")).toBe(
      "gha-dash-instance-machine-a",
    );
    expect(
      runnerBelongsToInstance(
        ["self-hosted", "CI", "gha-dash-instance-machine-a"],
        "machine-a",
      ),
    ).toBe(true);
    expect(
      runnerBelongsToInstance(
        ["self-hosted", "CI", "gha-dash-instance-machine-b"],
        "machine-a",
      ),
    ).toBe(false);
    expect(runnerBelongsToInstance(["self-hosted", "CI"], "")).toBe(true);
  });

  it("keeps instance labels out of runner pool grouping", () => {
    expect(
      poolLabels([
        "self-hosted",
        "linux",
        "gha-dash-instance-machine-a",
        "CI-Checks",
      ]),
    ).toEqual(["CI-Checks"]);
    expect(
      groupRunnersIntoPools([
        runner(1, [
          "self-hosted",
          "linux",
          "ci-checks",
          "gha-dash-instance-machine-a",
        ]),
        runner(2, [
          "self-hosted",
          "linux",
          "ci-checks",
          "gha-dash-instance-machine-b",
        ]),
      ]).pools.map((pool) => pool.label),
    ).toEqual(["ci-checks"]);
  });
});
