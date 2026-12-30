import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  type AutoscaleConfig,
  type CacheEntry,
  defaultAutoscaleConfig,
  defaultConfig,
  RUNNER_INSTANCE_ID_PATTERN,
} from "../types.js";

export function getConfigDir(): string {
  const override = process.env.GHA_DASH_CONFIG_DIR?.trim();
  if (override) return override;
  if (process.platform === "win32") {
    return join(
      process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"),
      "gha-dash",
    );
  }
  return join(
    process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
    "gha-dash",
  );
}

export function getListenHost(): string {
  const host = process.env.GHA_DASH_HOST?.trim();
  if (host) return host;
  return "127.0.0.1";
}

export function envRepos(): string[] | null {
  const raw = process.env.GHA_DASH_REPOS?.trim();
  if (!raw) return null;
  const repos = raw
    .split(",")
    .map((repo) => repo.trim())
    .filter(Boolean);
  return repos.length > 0 ? repos : null;
}

function envPositiveInt(name: string): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

export function isValidInstanceId(value: string): boolean {
  return RUNNER_INSTANCE_ID_PATTERN.test(value);
}

export function createInstanceId(): string {
  return randomBytes(4).toString("hex");
}

function configPath(): string {
  return join(getConfigDir(), "config.json");
}

function cachePath(): string {
  return join(getConfigDir(), "cache.json");
}

function resolveAutoscaleConfig(raw: unknown): AutoscaleConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...defaultAutoscaleConfig, pools: [] };
  }
  const value = raw as Partial<AutoscaleConfig>;
  return {
    enabled: value.enabled === true,
    intervalSeconds:
      typeof value.intervalSeconds === "number"
        ? value.intervalSeconds
        : defaultAutoscaleConfig.intervalSeconds,
    pools: Array.isArray(value.pools) ? value.pools : [],
  };
}

export async function readConfig(): Promise<AppConfig> {
  let config: AppConfig = {
    ...defaultConfig,
    autoscale: { ...defaultAutoscaleConfig, pools: [] },
  };
  try {
    const raw = await readFile(configPath(), "utf-8");
    const parsed = JSON.parse(raw);
    config = {
      ...defaultConfig,
      ...parsed,
      autoscale: resolveAutoscaleConfig(parsed.autoscale),
    };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }

  const repos = envRepos();
  if (repos) config.repos = repos;
  const refreshInterval = envPositiveInt("GHA_DASH_REFRESH_INTERVAL");
  if (refreshInterval) config.refreshInterval = refreshInterval;
  const envInstanceId = process.env.GHA_DASH_INSTANCE_ID?.trim();
  if (envInstanceId && isValidInstanceId(envInstanceId)) {
    config.instanceId = envInstanceId;
  } else if (
    typeof config.instanceId !== "string" ||
    !isValidInstanceId(config.instanceId)
  ) {
    config.instanceId = "";
  }

  return config;
}

export async function writeConfig(config: AppConfig): Promise<void> {
  const dir = getConfigDir();
  await mkdir(dir, { recursive: true });
  await writeFile(configPath(), JSON.stringify(config, null, 2) + "\n");
}

export async function readCacheFromDisk<T>(): Promise<Map<
  string,
  CacheEntry<T>
> | null> {
  try {
    const raw = await readFile(cachePath(), "utf-8");
    const entries: Array<[string, CacheEntry<T>]> = JSON.parse(raw);
    return new Map(entries);
  } catch {
    return null;
  }
}

export async function writeCacheToDisk<T>(
  store: IterableIterator<[string, CacheEntry<T>]>,
): Promise<void> {
  const dir = getConfigDir();
  await mkdir(dir, { recursive: true });
  await writeFile(cachePath(), JSON.stringify([...store]) + "\n");
}
