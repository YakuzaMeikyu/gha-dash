import { execSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractToken } from "../github.js";

vi.mock("node:child_process", () => ({
  execSync: vi.fn(),
}));

const mockExecSync = vi.mocked(execSync);

describe("extractToken", () => {
  beforeEach(() => {
    mockExecSync.mockReset();
    vi.stubEnv("GH_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses GH_TOKEN without invoking the gh CLI", () => {
    vi.stubEnv("GH_TOKEN", "gho_env_token");
    expect(extractToken()).toBe("gho_env_token");
    expect(mockExecSync).not.toHaveBeenCalled();
  });

  it("falls back to GITHUB_TOKEN", () => {
    vi.stubEnv("GITHUB_TOKEN", "gho_github_token");
    expect(extractToken()).toBe("gho_github_token");
  });

  it("extracts and trims the token from gh auth token", () => {
    mockExecSync.mockImplementation(((cmd: string) => {
      if (cmd === "which gh") return "/usr/bin/gh\n";
      if (cmd === "gh auth token") return "gho_abc123\n";
      return "";
    }) as unknown as typeof execSync);

    expect(extractToken()).toBe("gho_abc123");
  });

  it("throws if gh CLI is not found", () => {
    mockExecSync.mockImplementation((() => {
      throw new Error("not found");
    }) as unknown as typeof execSync);

    expect(() => extractToken()).toThrow("gh CLI not found");
  });

  it("throws if gh CLI is not authenticated", () => {
    let calls = 0;
    mockExecSync.mockImplementation((() => {
      calls++;
      if (calls === 1) return "/usr/bin/gh\n"; // which gh
      throw new Error("not logged in"); // gh auth token
    }) as unknown as typeof execSync);

    expect(() => extractToken()).toThrow(
      "No GitHub token. Set GH_TOKEN or GITHUB_TOKEN, or run: gh auth login",
    );
  });
});
