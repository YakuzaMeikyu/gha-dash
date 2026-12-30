import { describe, expect, it } from "vitest";
import type { WorkflowRun } from "../../types.js";
import {
  displayStatus,
  formatDuration,
  formatStatusLabel,
  normalizeCachedRun,
  relativeTime,
  runIdFromHtmlUrl,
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

  it("turns underscore tokens into sentence-case labels", () => {
    expect(formatStatusLabel("in_progress")).toBe("In progress");
    expect(formatStatusLabel("action_required")).toBe("Action required");
    expect(formatStatusLabel("timed_out")).toBe("Timed out");
    expect(formatStatusLabel("startup_failure")).toBe("Startup failure");
  });

  it("handles empty input", () => {
    expect(formatStatusLabel("")).toBe("");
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
