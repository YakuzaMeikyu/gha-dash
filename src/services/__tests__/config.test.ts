import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../types.js";
import {
  createInstanceId,
  getListenHost,
  isValidInstanceId,
  readConfig,
  writeConfig,
} from "../config.js";

const testDir = join(tmpdir(), `gha-dash-test-${process.pid}`);

beforeEach(() => {
  vi.stubEnv("XDG_CONFIG_HOME", testDir);
  vi.stubEnv("APPDATA", testDir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(testDir, { recursive: true, force: true });
});

describe("readConfig", () => {
  it("returns default config when no file exists", async () => {
    const config = await readConfig();
    expect(config).toEqual(defaultConfig);
  });

  it("reads and merges saved config with defaults", async () => {
    await writeConfig({ ...defaultConfig, repos: ["owner/repo"], port: 4000 });
    const config = await readConfig();
    expect(config.repos).toEqual(["owner/repo"]);
    expect(config.port).toBe(4000);
    expect(config.refreshInterval).toBe(defaultConfig.refreshInterval);
  });

  it("throws on corrupt JSON that is not ENOENT", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const dir = join(testDir, "gha-dash");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "config.json"), "not json!!!");
    await expect(readConfig()).rejects.toThrow();
  });
});

describe("environment overrides", () => {
  it("stores config in GHA_DASH_CONFIG_DIR when set", async () => {
    const customDir = join(testDir, "custom-gha-dash");
    vi.stubEnv("GHA_DASH_CONFIG_DIR", customDir);

    await writeConfig({ ...defaultConfig, repos: ["env/repo"] });

    const raw = await readFile(join(customDir, "config.json"), "utf-8");
    expect(JSON.parse(raw).repos).toEqual(["env/repo"]);
  });

  it("pins GHA_DASH_REPOS and GHA_DASH_REFRESH_INTERVAL", async () => {
    await writeConfig({ ...defaultConfig, repos: ["saved/repo"] });
    vi.stubEnv("GHA_DASH_REPOS", "owner/one, owner/two");
    vi.stubEnv("GHA_DASH_REFRESH_INTERVAL", "30");

    const config = await readConfig();

    expect(config.repos).toEqual(["owner/one", "owner/two"]);
    expect(config.refreshInterval).toBe(30);
  });

  it("reads GHA_DASH_INSTANCE_ID and keeps a saved instance id", async () => {
    await writeConfig({ ...defaultConfig, instanceId: "saved-machine" });
    expect((await readConfig()).instanceId).toBe("saved-machine");

    vi.stubEnv("GHA_DASH_INSTANCE_ID", " env-machine ");
    expect((await readConfig()).instanceId).toBe("env-machine");

    vi.stubEnv("GHA_DASH_INSTANCE_ID", "bad id!");
    vi.unstubAllEnvs();
    vi.stubEnv("XDG_CONFIG_HOME", testDir);
    vi.stubEnv("APPDATA", testDir);
    expect((await readConfig()).instanceId).toBe("saved-machine");
  });

  it("generates valid instance ids", () => {
    const id = createInstanceId();
    expect(isValidInstanceId(id)).toBe(true);
    expect(createInstanceId()).not.toBe(id);
    expect(isValidInstanceId("bad id!")).toBe(false);
  });

  it("ignores blank and invalid environment values", async () => {
    vi.stubEnv("GHA_DASH_REPOS", "   ");
    vi.stubEnv("GHA_DASH_REFRESH_INTERVAL", "not-a-number");

    const config = await readConfig();

    expect(config.repos).toEqual(defaultConfig.repos);
    expect(config.refreshInterval).toBe(defaultConfig.refreshInterval);
  });
});

describe("getListenHost", () => {
  it("defaults to loopback when GHA_DASH_HOST is unset", () => {
    expect(getListenHost()).toBe("127.0.0.1");
  });

  it("uses GHA_DASH_HOST when set", () => {
    vi.stubEnv("GHA_DASH_HOST", " 0.0.0.0 ");
    expect(getListenHost()).toBe("0.0.0.0");
  });

  it("falls back to loopback when GHA_DASH_HOST is blank", () => {
    vi.stubEnv("GHA_DASH_HOST", "   ");
    expect(getListenHost()).toBe("127.0.0.1");
  });
});

describe("writeConfig", () => {
  it("creates config directory and writes file", async () => {
    await writeConfig({ ...defaultConfig, repos: ["a/b"] });

    const configPath = join(testDir, "gha-dash", "config.json");
    const raw = await readFile(configPath, "utf-8");
    const parsed = JSON.parse(raw);
    expect(parsed.repos).toEqual(["a/b"]);
  });

  it("overwrites existing config", async () => {
    await writeConfig({ ...defaultConfig, port: 3000 });
    await writeConfig({ ...defaultConfig, port: 4000 });

    const config = await readConfig();
    expect(config.port).toBe(4000);
  });
});
