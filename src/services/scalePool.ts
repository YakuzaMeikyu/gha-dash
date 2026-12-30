import { request as httpRequest } from "node:http";
import {
  isRunnerInstanceLabel,
  RUNNER_INSTANCE_ID_PATTERN,
  runnerBelongsToInstance,
  runnerInstanceLabel,
} from "../types.js";

export type ScalePoolAction = "scale-up" | "scale-down" | "prune" | "hold";
export type RegistrationMode = "token" | "jit";
export type PlaceholderName =
  "repo" | "repoUrl" | "pool" | "runnerName" | "labels" | "token" | "jitConfig";

const SCALE_ACTIONS: ScalePoolAction[] = [
  "scale-up",
  "scale-down",
  "prune",
  "hold",
];
const PLACEHOLDER_NAMES: PlaceholderName[] = [
  "repo",
  "repoUrl",
  "pool",
  "runnerName",
  "labels",
  "token",
  "jitConfig",
];
const PLACEHOLDER_PATTERN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const DEFAULT_RUNNER_IMAGE = "myoung34/github-runner:latest";
const DEFAULT_RUNNER_NAME_PREFIX = "gha-runner";
const DEFAULT_RUNNER_ENV: Record<string, string> = {
  REPO_URL: "{{repoUrl}}",
  RUNNER_TOKEN: "{{token}}",
  RUNNER_NAME: "{{runnerName}}",
  RUNNER_LABELS: "{{labels}}",
};
const DEFAULT_OWN_LABEL_POOL = "gha-dash.pool";
const DEFAULT_OWN_LABEL_REPO = "gha-dash.repo";
const DEFAULT_OWN_LABEL_RUNNER = "gha-dash.runner";
const DEFAULT_GIT_MIRROR_VOLUME = "gha-git-mirror";
const DEFAULT_GIT_MIRROR_MOUNT_PATH = "/git-mirror";
const DOCKER_JOBS_LABEL = "docker-jobs";
const GIT_MIRROR_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GIT_MIRROR_OPTION_KEYS = new Set(["repos", "volume", "mountPath"]);

export interface ScalePoolInvocation {
  repo: string;
  pool: string;
  action: ScalePoolAction;
  target: number;
}

export interface GitMirrorConfig {
  repos: string[];
  volume?: string;
  mountPath?: string;
}

export interface ScalePoolConfigOverrides {
  runnerImage?: string;
  registration?: RegistrationMode;
  runnerNamePrefix?: string;
  labels?: string[];
  runnerEnv?: Record<string, string>;
  hostConfig?: Record<string, unknown>;
  dockerSocket?: string;
  githubApiUrl?: string;
  githubServerUrl?: string;
  runnerGroupId?: number;
  runnerWorkdir?: string;
  hostNetwork?: boolean;
  gitMirror?: GitMirrorConfig;
}

export interface ScalePoolConfigFile {
  defaults: ScalePoolConfigOverrides;
  pools: Record<string, ScalePoolConfigOverrides>;
}

export interface ScalePoolSettings {
  runnerImage: string;
  registration: RegistrationMode;
  runnerNamePrefix: string;
  labels: string[];
  instanceId: string;
  runnerEnv: Record<string, string>;
  hostConfig: Record<string, unknown>;
  dockerSocket: string;
  githubApiUrl: string;
  githubServerUrl: string;
  runnerGroupId: number;
}

export interface PoolRunner {
  id: number;
  name: string;
  status: string;
  busy: boolean;
  labels: string[];
}

export interface PoolContainer {
  id: string;
  name: string;
  running: boolean;
  labels: Record<string, string>;
  created: number;
}

export interface CreateContainerRequest {
  name: string;
  image: string;
  env: Record<string, string>;
  labels: Record<string, string>;
  hostConfig: Record<string, unknown>;
}

export interface GitHubClient {
  listRunners(repo: string): Promise<PoolRunner[]>;
  addLabels(repo: string, runnerId: number, labels: string[]): Promise<void>;
  createRegistrationToken(repo: string): Promise<string>;
  createJitConfig(
    repo: string,
    input: { name: string; labels: string[]; runnerGroupId: number },
  ): Promise<string>;
  deleteRunner(repo: string, runnerId: number): Promise<void>;
}

export interface DockerClient {
  listContainers(): Promise<PoolContainer[]>;
  pullImage(image: string): Promise<void>;
  createContainer(input: CreateContainerRequest): Promise<string>;
  startContainer(containerId: string): Promise<void>;
  removeContainer(containerId: string): Promise<void>;
}

export interface ReconcileScaleInput {
  repo: string;
  pool: string;
  action: ScalePoolAction;
  target: number;
  settings: ScalePoolSettings;
  github: GitHubClient;
  docker: DockerClient;
  nowMs?: number;
}

export interface ScalePoolResult {
  action: ScalePoolAction;
  target: number;
  online: number;
  started: string[];
  removed: string[];
  prunedRunners: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${field} must not be empty`);
  }
  return trimmed;
}

function requireHttpUrl(value: unknown, field: string): string {
  const raw = requireString(value, field);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${field} must be a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${field} must use http or https`);
  }
  return raw.replace(/\/+$/, "");
}

function parseStringRecord(
  value: unknown,
  field: string,
): Record<string, string> {
  if (!isRecord(value)) {
    throw new Error(`${field} must be an object of string values`);
  }
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!key.trim()) {
      throw new Error(`${field} keys must not be empty`);
    }
    if (typeof raw !== "string") {
      throw new Error(`${field}.${key} must be a string`);
    }
    result[key] = raw;
  }
  return result;
}

function parseStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array of strings`);
  }
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      throw new Error(`${field} must be an array of strings`);
    }
    const trimmed = item.trim();
    if (!trimmed) {
      throw new Error(`${field} entries must not be empty`);
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push(trimmed);
  }
  return labels;
}

function parseWorkdir(value: unknown, field: string): string {
  const raw = requireString(value, field);
  if (!raw.startsWith("/")) {
    throw new Error(`${field} must be an absolute POSIX path`);
  }
  const trimmed = raw.replace(/\/+$/, "");
  const segments = trimmed.split("/").slice(1);
  if (
    trimmed === "" ||
    segments.length === 0 ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    ) ||
    /\s/.test(trimmed) ||
    trimmed.includes(":")
  ) {
    throw new Error(
      `${field} must be an absolute POSIX path without whitespace, colons or relative segments`,
    );
  }
  return trimmed;
}

function parseGitMirror(value: unknown, field: string): GitMirrorConfig {
  if (!isRecord(value)) {
    throw new Error(`${field} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!GIT_MIRROR_OPTION_KEYS.has(key)) {
      throw new Error(`${field}.${key} is not a supported option`);
    }
  }
  if (!("repos" in value)) {
    throw new Error(`${field}.repos is required`);
  }
  const repos = parseStringArray(value.repos, `${field}.repos`);
  if (repos.length === 0) {
    throw new Error(`${field}.repos must list at least one owner/repo`);
  }
  for (const repo of repos) {
    if (!GIT_MIRROR_REPO_PATTERN.test(repo)) {
      throw new Error(`${field}.repos entries must use owner/repo`);
    }
    if (repo.toLowerCase().endsWith(".git")) {
      throw new Error(`${field}.repos entries must not end with .git`);
    }
  }
  const result: GitMirrorConfig = { repos };
  if ("volume" in value) {
    const volume = requireString(value.volume, `${field}.volume`);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(volume)) {
      throw new Error(
        `${field}.volume must use letters, digits, dot, dash or underscore`,
      );
    }
    result.volume = volume;
  }
  if ("mountPath" in value) {
    result.mountPath = parseWorkdir(value.mountPath, `${field}.mountPath`);
  }
  return result;
}

const CONFIG_OPTION_KEYS = new Set([
  "runnerImage",
  "registration",
  "runnerNamePrefix",
  "labels",
  "runnerEnv",
  "hostConfig",
  "dockerSocket",
  "githubApiUrl",
  "githubServerUrl",
  "runnerGroupId",
  "runnerWorkdir",
  "hostNetwork",
  "gitMirror",
]);

function parseOverrides(raw: unknown, field: string): ScalePoolConfigOverrides {
  if (!isRecord(raw)) {
    throw new Error(`${field} must be an object`);
  }
  for (const key of Object.keys(raw)) {
    if (!CONFIG_OPTION_KEYS.has(key)) {
      throw new Error(`${field}.${key} is not a supported option`);
    }
  }
  const result: ScalePoolConfigOverrides = {};
  if ("runnerImage" in raw) {
    result.runnerImage = requireString(raw.runnerImage, `${field}.runnerImage`);
  }
  if ("registration" in raw) {
    if (raw.registration !== "token" && raw.registration !== "jit") {
      throw new Error(`${field}.registration must be token or jit`);
    }
    result.registration = raw.registration;
  }
  if ("runnerNamePrefix" in raw) {
    const prefix = requireString(
      raw.runnerNamePrefix,
      `${field}.runnerNamePrefix`,
    );
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(prefix)) {
      throw new Error(
        `${field}.runnerNamePrefix must use letters, digits, dot, dash or underscore`,
      );
    }
    result.runnerNamePrefix = prefix;
  }
  if ("labels" in raw) {
    result.labels = parseStringArray(raw.labels, `${field}.labels`);
  }
  if ("runnerEnv" in raw) {
    result.runnerEnv = parseStringRecord(raw.runnerEnv, `${field}.runnerEnv`);
  }
  if ("hostConfig" in raw) {
    if (!isRecord(raw.hostConfig)) {
      throw new Error(`${field}.hostConfig must be an object`);
    }
    result.hostConfig = { ...raw.hostConfig };
  }
  if ("dockerSocket" in raw) {
    result.dockerSocket = requireString(
      raw.dockerSocket,
      `${field}.dockerSocket`,
    );
  }
  if ("githubApiUrl" in raw) {
    result.githubApiUrl = requireHttpUrl(
      raw.githubApiUrl,
      `${field}.githubApiUrl`,
    );
  }
  if ("githubServerUrl" in raw) {
    result.githubServerUrl = requireHttpUrl(
      raw.githubServerUrl,
      `${field}.githubServerUrl`,
    );
  }
  if ("runnerGroupId" in raw) {
    if (
      typeof raw.runnerGroupId !== "number" ||
      !Number.isInteger(raw.runnerGroupId) ||
      raw.runnerGroupId < 1
    ) {
      throw new Error(`${field}.runnerGroupId must be a positive integer`);
    }
    result.runnerGroupId = raw.runnerGroupId;
  }
  if ("runnerWorkdir" in raw) {
    result.runnerWorkdir = parseWorkdir(
      raw.runnerWorkdir,
      `${field}.runnerWorkdir`,
    );
  }
  if ("hostNetwork" in raw) {
    if (typeof raw.hostNetwork !== "boolean") {
      throw new Error(`${field}.hostNetwork must be a boolean`);
    }
    result.hostNetwork = raw.hostNetwork;
  }
  if ("gitMirror" in raw) {
    result.gitMirror = parseGitMirror(raw.gitMirror, `${field}.gitMirror`);
  }
  return result;
}

export function parseScalePoolConfigFile(raw: unknown): ScalePoolConfigFile {
  if (!isRecord(raw)) {
    throw new Error("Scale pool config must be a JSON object");
  }
  const pools: Record<string, ScalePoolConfigOverrides> = {};
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "pools") continue;
    rest[key] = value;
  }
  const defaults = parseOverrides(rest, "config");
  if ("pools" in raw) {
    if (!isRecord(raw.pools)) {
      throw new Error("config.pools must be an object keyed by pool label");
    }
    for (const [pool, value] of Object.entries(raw.pools)) {
      const label = pool.trim();
      if (!label) {
        throw new Error("config.pools keys must not be empty");
      }
      pools[label] = parseOverrides(value, `config.pools.${label}`);
    }
  }
  return { defaults, pools };
}

export function parseScalePoolInvocation(
  env: Record<string, string | undefined>,
): ScalePoolInvocation {
  const repo = (env.GHA_DASH_REPO ?? "").trim();
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error("GHA_DASH_REPO must use owner/repo");
  }
  const pool = (env.GHA_DASH_POOL ?? "").trim();
  if (!pool) {
    throw new Error("GHA_DASH_POOL is required");
  }
  const action = (env.GHA_DASH_ACTION ?? "").trim() as ScalePoolAction;
  if (!SCALE_ACTIONS.includes(action)) {
    throw new Error(
      `GHA_DASH_ACTION must be one of ${SCALE_ACTIONS.join(", ")}`,
    );
  }
  const rawTarget = (env.GHA_DASH_TARGET ?? "").trim();
  if (!/^\d+$/.test(rawTarget)) {
    throw new Error("GHA_DASH_TARGET must be a non-negative integer");
  }
  const target = Number(rawTarget);
  if (!Number.isSafeInteger(target) || target > 1000) {
    throw new Error("GHA_DASH_TARGET must be between 0 and 1000");
  }
  return { repo, pool, action, target };
}

function envValue(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

function envJsonRecord(
  env: Record<string, string | undefined>,
  name: string,
): Record<string, unknown> | undefined {
  const raw = envValue(env, name);
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} must be valid JSON`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`${name} must be a JSON object`);
  }
  return parsed;
}

function parseIntEnv(
  env: Record<string, string | undefined>,
  name: string,
): number | undefined {
  const raw = envValue(env, name);
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a positive integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function socketFromDockerHost(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (value.startsWith("unix://")) {
    const socketPath = value.slice("unix://".length);
    if (!socketPath) throw new Error("DOCKER_HOST unix socket path is empty");
    return socketPath;
  }
  if (value.startsWith("npipe://")) {
    const socketPath = value.slice("npipe://".length).replace(/\//g, "\\");
    if (!socketPath) throw new Error("DOCKER_HOST npipe path is empty");
    return socketPath;
  }
  throw new Error("DOCKER_HOST must use unix:// or npipe://");
}

function defaultDockerSocket(platform: NodeJS.Platform): string {
  return platform === "win32"
    ? "\\\\.\\pipe\\docker_engine"
    : "/var/run/docker.sock";
}

function findPoolOverrides(
  pools: Record<string, ScalePoolConfigOverrides>,
  pool: string,
): ScalePoolConfigOverrides | null {
  const target = pool.toLowerCase();
  for (const [label, overrides] of Object.entries(pools)) {
    if (label.toLowerCase() === target) return overrides;
  }
  return null;
}

function withPoolLabel(labels: string[], pool: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const label of [...labels, pool]) {
    const trimmed = label.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function withHostBinds(
  hostConfig: Record<string, unknown>,
  binds: string[],
): Record<string, unknown> {
  const raw = hostConfig.Binds;
  let existing: string[];
  if (raw === undefined) {
    existing = [];
  } else if (
    Array.isArray(raw) &&
    raw.every((entry): entry is string => typeof entry === "string")
  ) {
    existing = raw;
  } else {
    throw new Error(
      "hostConfig.Binds must be an array of strings when runnerWorkdir or gitMirror is configured",
    );
  }
  const next = [...existing];
  for (const bind of binds) {
    if (!next.includes(bind)) next.push(bind);
  }
  return { ...hostConfig, Binds: next };
}

function withHostNetwork(
  hostConfig: Record<string, unknown>,
): Record<string, unknown> {
  const mode = hostConfig.NetworkMode;
  if (mode !== undefined && mode !== "host") {
    throw new Error(
      "hostConfig.NetworkMode must be host when hostNetwork is true",
    );
  }
  return { ...hostConfig, NetworkMode: "host" };
}

function withGitMirrorEnv(
  runnerEnv: Record<string, string>,
  gitMirror: GitMirrorConfig,
  githubServerUrl: string,
): Record<string, string> {
  const mountPath = gitMirror.mountPath ?? DEFAULT_GIT_MIRROR_MOUNT_PATH;
  let highestKey = -1;
  for (const key of Object.keys(runnerEnv)) {
    const match = key.match(/^GIT_CONFIG_KEY_(\d+)$/);
    if (match) highestKey = Math.max(highestKey, Number(match[1]));
  }
  let existingCount = 0;
  const rawCount = runnerEnv.GIT_CONFIG_COUNT;
  if (rawCount !== undefined) {
    if (!/^\d+$/.test(rawCount)) {
      throw new Error(
        "runnerEnv.GIT_CONFIG_COUNT must be a non-negative integer",
      );
    }
    existingCount = Number(rawCount);
  }
  const start = Math.max(highestKey + 1, existingCount);
  const next = { ...runnerEnv };
  let index = start;
  for (const repo of gitMirror.repos) {
    const directory = `${mountPath}/${repo.replace("/", "__")}.git`;
    const key = `url.file://${directory}.insteadOf`;
    for (const suffix of ["", ".git"]) {
      next[`GIT_CONFIG_KEY_${index}`] = key;
      next[`GIT_CONFIG_VALUE_${index}`] = `${githubServerUrl}/${repo}${suffix}`;
      index++;
    }
  }
  next.GIT_CONFIG_COUNT = String(index);
  return next;
}

export interface ResolveScalePoolSettingsInput {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  pool: string;
  file?: ScalePoolConfigFile;
}

export function resolveScalePoolSettings(
  input: ResolveScalePoolSettingsInput,
): ScalePoolSettings {
  const { env, platform, pool } = input;
  const file = input.file ?? { defaults: {}, pools: {} };
  const poolOverrides = findPoolOverrides(file.pools, pool) ?? {};
  const merged: ScalePoolConfigOverrides = {
    ...file.defaults,
    ...poolOverrides,
  };

  const envImage = envValue(env, "GHA_DASH_RUNNER_IMAGE");
  const envPrefix = envValue(env, "GHA_DASH_RUNNER_NAME_PREFIX");
  const envLabelsRaw = envValue(env, "GHA_DASH_RUNNER_LABELS");
  const envLabels = envLabelsRaw
    ? parseStringArray(
        envLabelsRaw
          .split(",")
          .map((label) => label.trim())
          .filter(Boolean),
        "GHA_DASH_RUNNER_LABELS",
      )
    : undefined;
  const envRunnerEnvRaw = envJsonRecord(env, "GHA_DASH_RUNNER_ENV");
  const envRunnerEnv = envRunnerEnvRaw
    ? parseStringRecord(envRunnerEnvRaw, "GHA_DASH_RUNNER_ENV")
    : undefined;
  const envHostConfigRaw = envJsonRecord(env, "GHA_DASH_RUNNER_HOST_CONFIG");
  const envHostConfig = envHostConfigRaw ? { ...envHostConfigRaw } : undefined;
  const envRunnerWorkdirRaw = envValue(env, "GHA_DASH_RUNNER_WORKDIR");
  const envRunnerWorkdir =
    envRunnerWorkdirRaw === undefined
      ? undefined
      : parseWorkdir(envRunnerWorkdirRaw, "GHA_DASH_RUNNER_WORKDIR");
  const envHostNetworkRaw = envValue(env, "GHA_DASH_HOST_NETWORK");
  let envHostNetwork: boolean | undefined;
  if (envHostNetworkRaw !== undefined) {
    if (envHostNetworkRaw !== "true" && envHostNetworkRaw !== "false") {
      throw new Error("GHA_DASH_HOST_NETWORK must be true or false");
    }
    envHostNetwork = envHostNetworkRaw === "true";
  }
  const envGitMirrorRaw = envJsonRecord(env, "GHA_DASH_GIT_MIRROR");
  const envGitMirror = envGitMirrorRaw
    ? parseGitMirror(envGitMirrorRaw, "GHA_DASH_GIT_MIRROR")
    : undefined;
  const envSocket = envValue(env, "GHA_DASH_DOCKER_SOCKET");
  const envRegistration = envValue(env, "GHA_DASH_RUNNER_REGISTRATION");
  if (
    envRegistration !== undefined &&
    envRegistration !== "token" &&
    envRegistration !== "jit"
  ) {
    throw new Error("GHA_DASH_RUNNER_REGISTRATION must be token or jit");
  }
  const envRunnerGroupId = parseIntEnv(env, "GHA_DASH_RUNNER_GROUP_ID");
  const envInstanceId = envValue(env, "GHA_DASH_INSTANCE_ID");
  if (envInstanceId && !RUNNER_INSTANCE_ID_PATTERN.test(envInstanceId)) {
    throw new Error(
      "GHA_DASH_INSTANCE_ID must use letters, digits, dot, dash or underscore and be at most 32 characters",
    );
  }
  const instanceId = envInstanceId ?? "";

  const runnerImage = envImage ?? merged.runnerImage ?? DEFAULT_RUNNER_IMAGE;
  const registration =
    (envRegistration as RegistrationMode | undefined) ??
    merged.registration ??
    "token";
  const runnerNamePrefix =
    envPrefix ?? merged.runnerNamePrefix ?? DEFAULT_RUNNER_NAME_PREFIX;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(runnerNamePrefix)) {
    throw new Error(
      "runnerNamePrefix must use letters, digits, dot, dash or underscore",
    );
  }
  const runnerWorkdir = envRunnerWorkdir ?? merged.runnerWorkdir ?? undefined;
  const hostNetwork = envHostNetwork ?? merged.hostNetwork ?? false;
  const gitMirror = envGitMirror ?? merged.gitMirror ?? undefined;
  const poolLabels = withPoolLabel(envLabels ?? merged.labels ?? [], pool);
  const featureLabels =
    hostNetwork || runnerWorkdir
      ? withPoolLabel(poolLabels, DOCKER_JOBS_LABEL)
      : poolLabels;
  const labels = instanceId
    ? withPoolLabel(featureLabels, runnerInstanceLabel(instanceId))
    : featureLabels;
  const baseRunnerEnv =
    poolOverrides.runnerEnv ?? file.defaults.runnerEnv ?? DEFAULT_RUNNER_ENV;
  let runnerEnv = envRunnerEnv
    ? { ...baseRunnerEnv, ...envRunnerEnv }
    : { ...baseRunnerEnv };
  let hostConfig: Record<string, unknown> = {
    ...(file.defaults.hostConfig ?? {}),
    ...(poolOverrides.hostConfig ?? {}),
    ...(envHostConfig ?? {}),
  };
  if (runnerWorkdir) {
    if (runnerEnv.RUNNER_WORKDIR === undefined) {
      runnerEnv = {
        ...runnerEnv,
        RUNNER_WORKDIR: `${runnerWorkdir}/{{runnerName}}`,
      };
    }
    hostConfig = withHostBinds(hostConfig, [
      `${runnerWorkdir}:${runnerWorkdir}`,
    ]);
  }
  if (hostNetwork) {
    hostConfig = withHostNetwork(hostConfig);
  }
  if (gitMirror) {
    const mountPath = gitMirror.mountPath ?? DEFAULT_GIT_MIRROR_MOUNT_PATH;
    hostConfig = withHostBinds(hostConfig, [
      `${gitMirror.volume ?? DEFAULT_GIT_MIRROR_VOLUME}:${mountPath}:ro`,
    ]);
  }
  const dockerSocket =
    envSocket ??
    merged.dockerSocket ??
    socketFromDockerHost(env.DOCKER_HOST) ??
    defaultDockerSocket(platform);
  const githubApiUrl = requireHttpUrl(
    envValue(env, "GITHUB_API_URL") ??
      merged.githubApiUrl ??
      "https://api.github.com",
    "githubApiUrl",
  );
  const githubServerUrl = requireHttpUrl(
    envValue(env, "GITHUB_SERVER_URL") ??
      merged.githubServerUrl ??
      "https://github.com",
    "githubServerUrl",
  );
  if (gitMirror) {
    runnerEnv = withGitMirrorEnv(runnerEnv, gitMirror, githubServerUrl);
  }
  return {
    runnerImage,
    registration,
    runnerNamePrefix,
    labels,
    instanceId,
    runnerEnv,
    hostConfig,
    dockerSocket,
    githubApiUrl,
    githubServerUrl,
    runnerGroupId: envRunnerGroupId ?? merged.runnerGroupId ?? 1,
  };
}

function placeholdersIn(template: Record<string, string>): Set<string> {
  const names = new Set<string>();
  for (const value of Object.values(template)) {
    for (const match of value.matchAll(PLACEHOLDER_PATTERN)) {
      names.add(match[1]);
    }
  }
  return names;
}

export function templateUsesPlaceholder(
  template: Record<string, string>,
  name: PlaceholderName,
): boolean {
  return placeholdersIn(template).has(name);
}

export function renderRunnerEnv(
  template: Record<string, string>,
  values: Partial<Record<PlaceholderName, string>>,
): Record<string, string> {
  const rendered: Record<string, string> = {};
  for (const [key, value] of Object.entries(template)) {
    rendered[key] = value.replace(
      PLACEHOLDER_PATTERN,
      (match, name: string) => {
        if (!PLACEHOLDER_NAMES.includes(name as PlaceholderName)) {
          throw new Error(`Unknown placeholder ${match} in runnerEnv.${key}`);
        }
        return values[name as PlaceholderName] ?? "";
      },
    );
  }
  return rendered;
}

export function sanitizeRunnerSegment(value: string): string {
  const sanitized = value
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return sanitized || "runner";
}

export function buildRunnerName(
  prefix: string,
  pool: string,
  nowMs: number,
  index: number,
  usedNames: Set<string>,
): string {
  const base = `${prefix}-${sanitizeRunnerSegment(pool)}-${nowMs.toString(36)}`;
  for (let attempt = index; ; attempt++) {
    const suffix = `-${attempt}`;
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    if (!usedNames.has(candidate.toLowerCase())) {
      usedNames.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

interface GitHubErrorPayload {
  message?: unknown;
}

async function githubRequest(
  apiUrl: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  allowNotFound = false,
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "gha-dash-scale-pool",
  };
  let payload: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      method,
      headers,
      body: payload,
    });
  } catch (err) {
    throw new Error(
      `GitHub ${method} ${path} failed: ${(err as Error).message}`,
      { cause: err },
    );
  }
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (response.status === 404 && allowNotFound) return parsed;
  if (!response.ok) {
    const payloadMessage = isRecord(parsed)
      ? (parsed as GitHubErrorPayload).message
      : undefined;
    const detail =
      typeof payloadMessage === "string" && payloadMessage
        ? payloadMessage
        : text.slice(0, 200) || response.statusText;
    throw new Error(
      `GitHub ${method} ${path} failed with ${response.status}: ${detail}`,
    );
  }
  return parsed;
}

function parseRunner(raw: unknown): PoolRunner {
  if (!isRecord(raw)) throw new Error("Unexpected GitHub runner entry");
  if (
    typeof raw.id !== "number" ||
    typeof raw.name !== "string" ||
    typeof raw.status !== "string" ||
    typeof raw.busy !== "boolean" ||
    !Array.isArray(raw.labels)
  ) {
    throw new Error("Unexpected GitHub runner entry");
  }
  const labels: string[] = [];
  for (const label of raw.labels) {
    if (!isRecord(label) || typeof label.name !== "string") {
      throw new Error("Unexpected GitHub runner label entry");
    }
    labels.push(label.name);
  }
  return {
    id: raw.id,
    name: raw.name,
    status: raw.status,
    busy: raw.busy,
    labels,
  };
}

export function createGitHubClient(options: {
  apiUrl: string;
  token: string;
}): GitHubClient {
  const { apiUrl, token } = options;
  return {
    async listRunners(repo: string): Promise<PoolRunner[]> {
      const runners: PoolRunner[] = [];
      let totalCount = Number.POSITIVE_INFINITY;
      for (let page = 1; page <= 100; page++) {
        const payload = await githubRequest(
          apiUrl,
          token,
          "GET",
          `/repos/${repo}/actions/runners?per_page=100&page=${page}`,
        );
        if (!isRecord(payload) || !Array.isArray(payload.runners)) {
          throw new Error("Unexpected GitHub runners response");
        }
        if (typeof payload.total_count === "number") {
          totalCount = payload.total_count;
        }
        for (const raw of payload.runners) {
          runners.push(parseRunner(raw));
        }
        if (payload.runners.length < 100 || runners.length >= totalCount) {
          break;
        }
      }
      return runners;
    },
    async addLabels(
      repo: string,
      runnerId: number,
      labels: string[],
    ): Promise<void> {
      await githubRequest(
        apiUrl,
        token,
        "POST",
        `/repos/${repo}/actions/runners/${runnerId}/labels`,
        { labels },
      );
    },
    async createRegistrationToken(repo: string): Promise<string> {
      const payload = await githubRequest(
        apiUrl,
        token,
        "POST",
        `/repos/${repo}/actions/runners/registration-token`,
      );
      if (!isRecord(payload) || typeof payload.token !== "string") {
        throw new Error("Unexpected GitHub registration token response");
      }
      return payload.token;
    },
    async createJitConfig(
      repo: string,
      input: { name: string; labels: string[]; runnerGroupId: number },
    ): Promise<string> {
      const payload = await githubRequest(
        apiUrl,
        token,
        "POST",
        `/repos/${repo}/actions/runners/generate-jitconfig`,
        {
          name: input.name,
          runner_group_id: input.runnerGroupId,
          labels: input.labels,
          work_folder: "_work",
        },
      );
      if (
        !isRecord(payload) ||
        typeof payload.encoded_jit_config !== "string"
      ) {
        throw new Error("Unexpected GitHub JIT config response");
      }
      return payload.encoded_jit_config;
    },
    async deleteRunner(repo: string, runnerId: number): Promise<void> {
      await githubRequest(
        apiUrl,
        token,
        "DELETE",
        `/repos/${repo}/actions/runners/${runnerId}`,
        undefined,
        true,
      );
    },
  };
}

interface DockerResponse {
  status: number;
  body: string;
}

function dockerErrorMessage(response: DockerResponse): string {
  try {
    const parsed: unknown = JSON.parse(response.body);
    if (isRecord(parsed) && typeof parsed.message === "string") {
      return parsed.message.slice(0, 400);
    }
  } catch {
    return response.body.slice(0, 400) || `HTTP ${response.status}`;
  }
  return response.body.slice(0, 400) || `HTTP ${response.status}`;
}

function dockerRequest(
  socketPath: string,
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 50_000,
): Promise<DockerResponse> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = {};
  if (payload !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        socketPath,
        method,
        path,
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
        response.on("error", (err) => {
          reject(
            new Error(`Docker API ${method} ${path} failed: ${err.message}`),
          );
        });
      },
    );
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`Docker API ${method} ${path} timed out`));
    });
    request.on("error", (err) => {
      reject(new Error(`Docker API ${method} ${path} failed: ${err.message}`));
    });
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

function expectStatus(
  response: DockerResponse,
  allowed: number[],
  action: string,
): void {
  if (!allowed.includes(response.status)) {
    throw new Error(
      `Docker ${action} failed with ${response.status}: ${dockerErrorMessage(response)}`,
    );
  }
}

export function splitImageReference(image: string): {
  fromImage: string;
  tag?: string;
} {
  const trimmed = image.trim();
  if (trimmed.includes("@")) return { fromImage: trimmed };
  const lastSlash = trimmed.lastIndexOf("/");
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > lastSlash) {
    return {
      fromImage: trimmed.slice(0, lastColon),
      tag: trimmed.slice(lastColon + 1),
    };
  }
  return { fromImage: trimmed, tag: "latest" };
}

function parseDockerContainers(payload: unknown): PoolContainer[] {
  if (!Array.isArray(payload)) {
    throw new Error("Unexpected Docker container list response");
  }
  return payload.map((raw) => {
    if (!isRecord(raw) || typeof raw.Id !== "string") {
      throw new Error("Unexpected Docker container entry");
    }
    const names = Array.isArray(raw.Names) ? raw.Names : [];
    const firstName =
      typeof names[0] === "string"
        ? names[0].replace(/^\//, "")
        : raw.Id.slice(0, 12);
    const labels: Record<string, string> = {};
    if (isRecord(raw.Labels)) {
      for (const [key, value] of Object.entries(raw.Labels)) {
        if (typeof value === "string") labels[key] = value;
      }
    }
    return {
      id: raw.Id,
      name: firstName,
      running: raw.State === "running",
      labels,
      created: typeof raw.Created === "number" ? raw.Created : 0,
    };
  });
}

export function createDockerClient(options: {
  socketPath: string;
}): DockerClient {
  const socketPath = options.socketPath;
  const client: DockerClient = {
    async listContainers(): Promise<PoolContainer[]> {
      const response = await dockerRequest(
        socketPath,
        "GET",
        "/containers/json?all=1",
      );
      expectStatus(response, [200], "container list");
      let payload: unknown;
      try {
        payload = JSON.parse(response.body);
      } catch {
        throw new Error("Docker container list returned invalid JSON");
      }
      return parseDockerContainers(payload);
    },
    async pullImage(image: string): Promise<void> {
      const { fromImage, tag } = splitImageReference(image);
      const query = new URLSearchParams({ fromImage });
      if (tag) query.set("tag", tag);
      const response = await dockerRequest(
        socketPath,
        "POST",
        `/images/create?${query.toString()}`,
        undefined,
        55_000,
      );
      expectStatus(response, [200], `image pull ${image}`);
      for (const line of response.body.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (isRecord(parsed) && typeof parsed.error === "string") {
          throw new Error(`Docker image pull ${image} failed: ${parsed.error}`);
        }
      }
    },
    async createContainer(input: CreateContainerRequest): Promise<string> {
      const body = {
        Image: input.image,
        Env: Object.entries(input.env).map(([key, value]) => `${key}=${value}`),
        Labels: input.labels,
        HostConfig: input.hostConfig,
      };
      const path = `/containers/create?name=${encodeURIComponent(input.name)}`;
      let response = await dockerRequest(socketPath, "POST", path, body);
      if (response.status === 404) {
        await client.pullImage(input.image);
        response = await dockerRequest(socketPath, "POST", path, body);
      }
      expectStatus(response, [201], "container create");
      let parsed: unknown;
      try {
        parsed = JSON.parse(response.body);
      } catch {
        throw new Error("Docker container create returned invalid JSON");
      }
      if (!isRecord(parsed) || typeof parsed.Id !== "string") {
        throw new Error("Unexpected Docker container create response");
      }
      return parsed.Id;
    },
    async startContainer(containerId: string): Promise<void> {
      const response = await dockerRequest(
        socketPath,
        "POST",
        `/containers/${encodeURIComponent(containerId)}/start`,
      );
      expectStatus(response, [204, 304], "container start");
    },
    async removeContainer(containerId: string): Promise<void> {
      const response = await dockerRequest(
        socketPath,
        "DELETE",
        `/containers/${encodeURIComponent(containerId)}?force=1`,
      );
      expectStatus(response, [204, 404], "container remove");
    },
  };
  return client;
}

function normalized(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function containerRunnerName(container: PoolContainer): string {
  const labelRunner = container.labels[DEFAULT_OWN_LABEL_RUNNER]?.trim();
  return labelRunner || container.name;
}

function matchPoolContainer(
  container: PoolContainer,
  repo: string,
  pool: string,
  poolRunnerNames: Set<string>,
): { container: PoolContainer; runnerName: string } | null {
  const labelPool = container.labels[DEFAULT_OWN_LABEL_POOL]?.trim();
  if (labelPool) {
    if (normalized(labelPool) !== normalized(pool)) return null;
    const labelRepo = container.labels[DEFAULT_OWN_LABEL_REPO]?.trim();
    if (labelRepo && normalized(labelRepo) !== normalized(repo)) return null;
    return { container, runnerName: containerRunnerName(container) };
  }
  if (poolRunnerNames.has(normalized(container.name))) {
    return { container, runnerName: container.name };
  }
  return null;
}

function poolRunnerLabels(runner: PoolRunner, pool: string): boolean {
  return runner.labels.some(
    (label) => label.toLowerCase() === pool.toLowerCase(),
  );
}

export function reconcilePoolScale(
  input: ReconcileScaleInput,
): Promise<ScalePoolResult> {
  return reconcilePoolScaleInternal(input);
}

async function reconcilePoolScaleInternal(
  input: ReconcileScaleInput,
): Promise<ScalePoolResult> {
  const { repo, pool, action, target, settings, github, docker } = input;
  const runners = await github.listRunners(repo);
  const allPoolRunners = runners.filter((runner) =>
    poolRunnerLabels(runner, pool),
  );
  const containers = await docker.listContainers();
  const allPoolRunnerNames = new Set(
    allPoolRunners.map((runner) => normalized(runner.name)),
  );
  const poolContainers = containers
    .map((container) =>
      matchPoolContainer(container, repo, pool, allPoolRunnerNames),
    )
    .filter(
      (entry): entry is { container: PoolContainer; runnerName: string } =>
        entry !== null,
    );
  const instanceId = settings.instanceId.trim();
  if (instanceId) {
    const instanceLabel = runnerInstanceLabel(instanceId);
    const localRunnerNames = new Set(
      poolContainers.map((entry) => normalized(entry.runnerName)),
    );
    for (const runner of allPoolRunners) {
      if (!localRunnerNames.has(normalized(runner.name))) continue;
      if (runner.labels.some(isRunnerInstanceLabel)) continue;
      await github.addLabels(repo, runner.id, [instanceLabel]);
      runner.labels = [...runner.labels, instanceLabel];
    }
  }
  const poolRunners = instanceId
    ? allPoolRunners.filter((runner) =>
        runnerBelongsToInstance(runner.labels, instanceId),
      )
    : allPoolRunners;
  const allRunnersByName = new Map<string, PoolRunner>();
  for (const runner of allPoolRunners) {
    allRunnersByName.set(normalized(runner.name), runner);
  }
  const localPoolContainers = poolContainers.filter((entry) => {
    const runner = allRunnersByName.get(normalized(entry.runnerName));
    if (!runner || !instanceId) return true;
    if (runnerBelongsToInstance(runner.labels, instanceId)) return true;
    return !runner.labels.some(isRunnerInstanceLabel);
  });
  const onlineRunners = poolRunners.filter(
    (runner) => runner.status === "online",
  );
  const result: ScalePoolResult = {
    action,
    target,
    online: onlineRunners.length,
    started: [],
    removed: [],
    prunedRunners: 0,
  };
  if (action === "hold") return result;
  const runnersByName = new Map<string, PoolRunner>();
  for (const runner of poolRunners) {
    runnersByName.set(normalized(runner.name), runner);
  }

  const removeLocal = async (container: PoolContainer) => {
    await docker.removeContainer(container.id);
    result.removed.push(container.name);
  };

  if (action === "prune") {
    for (const entry of localPoolContainers) {
      const runner = runnersByName.get(normalized(entry.runnerName));
      const stale =
        !entry.container.running || !runner || runner.status !== "online";
      if (stale) await removeLocal(entry.container);
    }
    for (const runner of poolRunners) {
      if (runner.status !== "online") {
        await github.deleteRunner(repo, runner.id);
        result.prunedRunners++;
      }
    }
    return result;
  }

  if (action === "scale-down") {
    const removable = onlineRunners.length - target;
    if (removable <= 0) return result;
    const idleRunners = onlineRunners.filter((runner) => !runner.busy);
    if (idleRunners.length < removable) {
      throw new Error(
        `Cannot scale down: only ${idleRunners.length} idle runner(s), need ${removable}`,
      );
    }
    const containerByRunner = new Map<string, PoolContainer>();
    for (const entry of localPoolContainers) {
      if (!entry.container.running) continue;
      const key = normalized(entry.runnerName);
      const existing = containerByRunner.get(key);
      if (!existing || entry.container.created > existing.created) {
        containerByRunner.set(key, entry.container);
      }
    }
    const candidates = idleRunners
      .map((runner) => ({
        runner,
        container: containerByRunner.get(normalized(runner.name)),
      }))
      .filter(
        (entry): entry is { runner: PoolRunner; container: PoolContainer } =>
          entry.container !== undefined,
      );
    if (candidates.length < removable) {
      throw new Error(
        `Cannot scale down: ${removable} idle runner(s) must be removed but only ${candidates.length} have a running local container`,
      );
    }
    candidates.sort((left, right) => {
      if (right.container.created !== left.container.created) {
        return right.container.created - left.container.created;
      }
      return right.container.name.localeCompare(left.container.name);
    });
    for (const entry of candidates.slice(0, removable)) {
      await removeLocal(entry.container);
      await github.deleteRunner(repo, entry.runner.id);
    }
    return result;
  }

  if (action === "scale-up") {
    for (const entry of localPoolContainers) {
      const runner = runnersByName.get(normalized(entry.runnerName));
      const stale = !entry.container.running || !runner;
      if (stale) await removeLocal(entry.container);
    }
    const need = target - onlineRunners.length;
    if (need <= 0) return result;
    if (!settings.runnerImage.trim()) {
      throw new Error("runnerImage is required to start runner containers");
    }
    const usesToken = templateUsesPlaceholder(settings.runnerEnv, "token");
    const usesJit = templateUsesPlaceholder(settings.runnerEnv, "jitConfig");
    if (settings.registration === "token" && !usesToken) {
      throw new Error(
        "runnerEnv must reference {{token}} when registration is token",
      );
    }
    if (settings.registration === "jit" && !usesJit) {
      throw new Error(
        "runnerEnv must reference {{jitConfig}} when registration is jit",
      );
    }
    const registrationToken = usesToken
      ? await github.createRegistrationToken(repo)
      : "";
    const usedNames = new Set<string>();
    for (const runner of allPoolRunners) {
      usedNames.add(normalized(runner.name));
    }
    for (const container of containers) {
      usedNames.add(normalized(container.name));
    }
    const nowMs = input.nowMs ?? Date.now();
    const repoUrl = `${settings.githubServerUrl}/${repo}`;
    const labelValue = settings.labels.join(",");
    for (let index = 0; index < need; index++) {
      const runnerName = buildRunnerName(
        settings.runnerNamePrefix,
        pool,
        nowMs,
        index,
        usedNames,
      );
      const jitConfig = usesJit
        ? await github.createJitConfig(repo, {
            name: runnerName,
            labels: settings.labels,
            runnerGroupId: settings.runnerGroupId,
          })
        : "";
      const env = renderRunnerEnv(settings.runnerEnv, {
        repo,
        repoUrl,
        pool,
        runnerName,
        labels: labelValue,
        token: registrationToken,
        jitConfig,
      });
      const containerId = await docker.createContainer({
        name: runnerName,
        image: settings.runnerImage,
        env,
        labels: {
          [DEFAULT_OWN_LABEL_POOL]: pool,
          [DEFAULT_OWN_LABEL_REPO]: repo,
          [DEFAULT_OWN_LABEL_RUNNER]: runnerName,
        },
        hostConfig: settings.hostConfig,
      });
      try {
        await docker.startContainer(containerId);
      } catch (err) {
        try {
          await docker.removeContainer(containerId);
        } catch {
          console.error(
            `scale-pool: failed to remove container ${runnerName} after start error`,
          );
        }
        throw err;
      }
      result.started.push(runnerName);
    }
    return result;
  }

  throw new Error(`Unsupported action: ${String(action)}`);
}
