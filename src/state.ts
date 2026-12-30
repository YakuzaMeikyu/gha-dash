import type { Octokit } from "@octokit/rest";
import { EventEmitter } from "node:events";
import {
  buildPoolKey,
  buildScaleEnvironment,
  planPoolScale,
  runScaleCommand,
  scopeRunnerPool,
} from "./services/autoscaler.js";
import { Cache } from "./services/cache.js";
import {
  createInstanceId,
  envRepos,
  readConfig,
  writeConfig,
} from "./services/config.js";
import { EtagCache, installEtagHook } from "./services/etagCache.js";
import {
  createOctokit,
  createRunsOctokit,
  extractToken,
  fetchActiveWorkflowIds,
  fetchAllRuns,
  fetchRateLimit,
  fetchRepoMeta,
  fetchUserRepos,
  fetchWorkflowRuns,
} from "./services/github.js";
import { fetchActiveJobsForRepo, type ActiveJob } from "./services/jobs.js";
import { fetchRunnersForRepos } from "./services/runners.js";
import {
  computeNextRefresh,
  updateDurationHistory,
} from "./services/scheduler.js";
import {
  SCALE_DOWN_COOLDOWN_MS,
  SCALE_UP_COOLDOWN_MS,
  defaultAutoscaleConfig,
  normalizeCachedRun,
  type AppConfig,
  type AutoscaleConfig,
  type AutoscalePoolConfig,
  type AutoscalePoolStatus,
  type AutoscaleStatus,
  type RepoRunners,
  type RunnersResponse,
  type ScaleAction,
  type WorkflowRun,
} from "./types.js";

export interface AppState {
  config: AppConfig;

  octokit: Octokit;

  runsOctokit: Octokit;

  token: string;
  etagCache: EtagCache;
  username: string;
  cache: Cache<WorkflowRun[]>;
  repoCanPush: Map<string, boolean>;

  workflowIds: Map<string, Set<number>>;
  rateLimit: { remaining: number; limit: number; checkedAt: Date } | null;

  runnersCache: RunnersResponse | null;
}

let state: AppState | null = null;
export let refreshing = false;

export const stateEvents = new EventEmitter();
let refreshPromise: Promise<void> | null = null;
let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
let fullRefreshTimeout: ReturnType<typeof setTimeout> | null = null;
const BASELINE_COUNTED_CALLS_PER_REPO = 1;

export function getAppState(): AppState {
  if (!state)
    throw new Error("App not initialized. Call initAppState() first.");
  return state;
}

export async function initAppState(): Promise<AppState> {
  const token = extractToken();
  const octokit = createOctokit(token);
  const runsOctokit = createRunsOctokit(token);
  const etagCache = new EtagCache();
  installEtagHook(octokit, etagCache);

  const { data: user } = await octokit.users.getAuthenticated();
  const config = await readConfig();
  if (!config.instanceId) {
    config.instanceId = createInstanceId();
    await writeConfig(config);
  }
  const pinnedRepos = envRepos();
  if (pinnedRepos) {
    config.availableRepos = Array.from(
      new Set([...config.availableRepos, ...pinnedRepos]),
    );
  }

  const cache = new Cache<WorkflowRun[]>(config.refreshInterval);

  const loaded = await cache.loadFromDisk();
  if (loaded) {
    if (config.repos.length > 0) {
      const keep = new Set(config.repos);
      for (const [repo] of cache.entries()) {
        if (!keep.has(repo)) cache.delete(repo);
      }
    }

    let normalized = false;
    for (const [repo, entry] of cache.entries()) {
      const runs = entry.data;
      const fixed = runs.map(normalizeCachedRun);
      if (fixed.some((run, index) => run !== runs[index])) {
        cache.replace(repo, fixed);
        normalized = true;
      }
    }
    if (normalized) await cache.saveToDisk();
    console.log(`Restored ${cache.size()} repos from disk cache`);
  }

  state = {
    config,
    octokit,
    runsOctokit,
    token,
    etagCache,
    username: user.login,
    cache,
    repoCanPush: new Map(),
    workflowIds: new Map(),
    rateLimit: null,
    runnersCache: null,
  };

  return state;
}

const RUNNERS_CACHE_TTL_MS = 45_000;
const RUNNER_ERROR_TTL_MS = 5 * 60_000;
const runnerErrors = new Map<string, { message: string; until: number }>();
let runnersPromise: Promise<RunnersResponse> | null = null;

function emptyRepoRunners(repo: string, error: string | null): RepoRunners {
  return {
    repo,
    runners: [],
    pools: [],
    summary: { total: 0, idle: 0, busy: 0, offline: 0 },
    error,
  };
}

export async function getRunners(force = false): Promise<RunnersResponse> {
  if (!state) {
    throw new Error("App not initialized. Call initAppState() first.");
  }
  const cached = state.runnersCache;
  if (
    !force &&
    cached &&
    Date.now() - new Date(cached.checkedAt).getTime() < RUNNERS_CACHE_TTL_MS
  ) {
    return cached;
  }
  if (runnersPromise) return runnersPromise;
  runnersPromise = loadRunners(force).finally(() => {
    runnersPromise = null;
  });
  return runnersPromise;
}

async function loadRunners(force: boolean): Promise<RunnersResponse> {
  const current = state;
  if (!current) {
    throw new Error("App not initialized. Call initAppState() first.");
  }
  const now = Date.now();
  const cached = current.runnersCache;
  const floor = current.config.rateLimitFloor;
  if (current.rateLimit && current.rateLimit.remaining <= floor) {
    if (cached) return cached;
    return {
      repos: current.config.repos.map((repo) =>
        emptyRepoRunners(
          repo,
          "Rate limit floor reached; runner refresh skipped",
        ),
      ),
      checkedAt: new Date(now).toISOString(),
    };
  }

  const cachedByRepo = new Map<string, RepoRunners>();
  for (const entry of cached?.repos ?? []) cachedByRepo.set(entry.repo, entry);

  const toFetch = current.config.repos.filter(
    (repo) => force || (runnerErrors.get(repo)?.until ?? 0) <= now,
  );
  if (toFetch.length > 0) {
    const fetched = await fetchRunnersForRepos(current.octokit, toFetch);
    for (const entry of fetched.repos) {
      if (entry.error) {
        if (/admin repository access/i.test(entry.error)) {
          runnerErrors.set(entry.repo, {
            message: entry.error,
            until: now + RUNNER_ERROR_TTL_MS,
          });
        }
      } else {
        runnerErrors.delete(entry.repo);
      }
      cachedByRepo.set(entry.repo, entry);
    }
  }

  const repos = current.config.repos.map((repo) => {
    const existing = cachedByRepo.get(repo);
    if (existing) return existing;
    const latched = runnerErrors.get(repo);
    return emptyRepoRunners(
      repo,
      latched && latched.until > now ? latched.message : null,
    );
  });
  repos.sort((a, b) => a.repo.localeCompare(b.repo));
  const data: RunnersResponse = {
    repos,
    checkedAt: new Date(now).toISOString(),
  };
  current.runnersCache = data;
  return data;
}

export function refreshRuns(): Promise<void> {
  if (!state) return Promise.resolve();
  if (refreshPromise) return refreshPromise;
  refreshPromise = doRefresh().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

async function doRefresh(): Promise<void> {
  if (!state) return;
  refreshing = true;

  if (refreshTimeout) {
    clearTimeout(refreshTimeout);
    refreshTimeout = null;
  }

  try {
    const checkedRateLimit = await fetchRateLimit(state.octokit).catch(
      () => null,
    );
    if (checkedRateLimit) {
      state.rateLimit = { ...checkedRateLimit, checkedAt: new Date() };
    }

    if (state.rateLimit) {
      const { remaining, limit } = state.rateLimit;
      const floor = state.config.rateLimitFloor;

      if (remaining <= floor) {
        console.log(
          `Rate limit: ${remaining}/${limit} remaining (floor: ${floor}). Skipping refresh.`,
        );
        return;
      }
    }

    if (state.config.availableRepos.length === 0) {
      const discovered = await fetchUserRepos(state.octokit);
      state.config.availableRepos = discovered;

      if (state.config.repos.length === 0) {
        state.config.repos = discovered;
      }
      await writeConfig(state.config);
      console.log(`Discovered ${discovered.length} repos, saved to config`);
    }

    const repos = state.config.repos;

    const maxRepos = computeBudget(state, repos.length);

    const { runs, canPush, errors, discoveredBranches, workflowIds } =
      await fetchAllRuns(
        state.octokit,
        state.runsOctokit,
        repos,
        state.config.branches,
        maxRepos,
      );

    for (const [repo, repoRuns] of runs) {
      state.cache.set(repo, repoRuns);
    }

    for (const [repo, pushAllowed] of canPush) {
      state.repoCanPush.set(repo, pushAllowed);
    }

    for (const [repo, ids] of workflowIds) {
      state.workflowIds.set(repo, ids);
    }

    for (const [repo, message] of errors) {
      state.cache.setError(repo, message);
    }

    let configDirty = false;

    if (Object.keys(discoveredBranches).length > 0) {
      state.config.branches = {
        ...state.config.branches,
        ...discoveredBranches,
      };
      configDirty = true;
    }

    const allCompleted: WorkflowRun[] = [];
    for (const [, repoRuns] of runs) {
      for (const run of repoRuns) {
        if (run.status === "completed" && run.duration > 0) {
          allCompleted.push(run);
        }
      }
    }
    const updatedDurations = updateDurationHistory(
      state.config.workflowDurations,
      allCompleted,
    );
    if (updatedDurations) {
      state.config.workflowDurations = updatedDurations;
      configDirty = true;
    }

    if (configDirty) {
      await writeConfig(state.config);
    }

    await state.cache.saveToDisk();

    const refreshedRateLimit = await fetchRateLimit(state.octokit).catch(
      () => null,
    );
    if (refreshedRateLimit) {
      state.rateLimit = { ...refreshedRateLimit, checkedAt: new Date() };
      const noEtag = state.etagCache.noEtagResponses();
      const noEtagSuffix = noEtag > 0 ? ` (${noEtag} without etag!)` : "";
      console.log(
        `Refreshed ${runs.size} repos. API: ${state.rateLimit.remaining}/${state.rateLimit.limit} remaining. ETag cache: ${state.etagCache.hits()} hits / ${state.etagCache.misses()} misses${noEtagSuffix} (${state.etagCache.size()} entries)`,
      );
    }
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 401) {
      try {
        const newToken = extractToken();
        state.token = newToken;
        state.octokit = createOctokit(newToken);
        state.runsOctokit = createRunsOctokit(newToken);
        state.runnersCache = null;
        installEtagHook(state.octokit, state.etagCache);
        console.log("Re-extracted GitHub token after 401");
      } catch {
        console.error(
          "Token expired and re-extraction failed. Run: gh auth login",
        );
      }
    } else {
      console.error("Refresh failed:", (err as Error).message);
    }
  } finally {
    refreshing = false;
    stateEvents.emit("refreshed");
    scheduleFullRefresh();
    scheduleActiveRefresh();
  }
}

export function computeBudget(
  state: AppState,
  totalRepos: number,
): number | undefined {
  if (!state.rateLimit) return undefined;

  const { remaining, limit } = state.rateLimit;
  const floor = state.config.rateLimitFloor;
  const pct = state.config.rateBudgetPct / 100;

  const budgetFromPct = Math.floor(limit * pct);
  const available = Math.min(remaining - floor, budgetFromPct);

  const affordableRepos = Math.floor(
    available / BASELINE_COUNTED_CALLS_PER_REPO,
  );

  if (affordableRepos >= totalRepos) return undefined;
  if (available <= 0) return 0;

  return affordableRepos;
}

export function startBackgroundRefresh(): void {
  if (!state) return;

  const newestEntry = getNewestCacheEntry(state);
  const cacheAgeMs = newestEntry ? Date.now() - newestEntry : Infinity;
  const configuredIntervalMs = state.config.refreshInterval * 1000;

  if (cacheAgeMs < configuredIntervalMs) {
    const ageMin = Math.round(cacheAgeMs / 60_000);
    console.log(`Cache is fresh (${ageMin}m old), skipping initial refresh`);
  } else {
    refreshRuns();
  }

  scheduleFullRefresh();
  scheduleActiveRefresh();
  syncAutoscalerSchedule();
}

function scheduleFullRefresh(): void {
  if (!state) return;
  if (fullRefreshTimeout) clearTimeout(fullRefreshTimeout);

  const configuredIntervalMs = state.config.refreshInterval * 1000;

  fullRefreshTimeout = setTimeout(() => {
    refreshRuns();
  }, configuredIntervalMs);
}

function scheduleActiveRefresh(): void {
  if (!state) return;
  if (refreshTimeout) clearTimeout(refreshTimeout);
  refreshTimeout = null;

  const configuredIntervalMs = state.config.refreshInterval * 1000;
  const cachedEntries = getCachedRunEntries(state);
  const { delayMs, activeRepos } = computeNextRefresh(
    cachedEntries,
    state.config.workflowDurations,
    configuredIntervalMs,
  );

  if (activeRepos.length === 0) return;

  console.log(
    `Active runs in ${activeRepos.length} repo(s), targeted refresh in ${Math.round(delayMs / 1000)}s`,
  );

  refreshTimeout = setTimeout(async () => {
    for (const repo of activeRepos) {
      if (refreshing) break;
      await refreshRepoActive(repo);
    }
    if (!refreshing) {
      stateEvents.emit("refreshed");
      scheduleActiveRefresh();
    }
  }, delayMs);
}

function getCachedRunEntries(state: AppState): [string, WorkflowRun[]][] {
  const result: [string, WorkflowRun[]][] = [];
  for (const [repo, entry] of state.cache.entries()) {
    result.push([repo, entry.data]);
  }
  return result;
}

function getNewestCacheEntry(state: AppState): number | null {
  let newest: number | null = null;
  for (const [, entry] of state.cache.entries()) {
    if (newest === null || entry.fetchedAt > newest) {
      newest = entry.fetchedAt;
    }
  }
  return newest;
}

export async function refreshRepo(fullName: string): Promise<void> {
  if (!state) return;

  const [owner, repo] = fullName.split("/");

  const meta = await fetchRepoMeta(state.octokit, owner, repo);
  if (!state.config.branches[fullName]) {
    state.config.branches[fullName] = meta.defaultBranch;
    await writeConfig(state.config);
  }

  try {
    const activeIds = await fetchActiveWorkflowIds(state.octokit, owner, repo);
    state.repoCanPush.set(fullName, meta.canPush);
    state.workflowIds.set(fullName, activeIds);

    const runs = await fetchWorkflowRuns(
      state.runsOctokit,
      owner,
      repo,
      activeIds,
    );

    state.cache.set(fullName, runs);
    await state.cache.saveToDisk();

    const completed = runs.filter(
      (r) => r.status === "completed" && r.duration > 0,
    );
    const updatedDurations = updateDurationHistory(
      state.config.workflowDurations,
      completed,
    );
    if (updatedDurations) {
      state.config.workflowDurations = updatedDurations;
      await writeConfig(state.config);
    }
  } catch (err) {
    state.cache.setError(fullName, (err as Error).message);
  }
}

export async function refreshRepoActive(fullName: string): Promise<void> {
  if (!state) return;

  const [owner, repo] = fullName.split("/");
  const cachedIds = state.workflowIds.get(fullName);

  try {
    const runs = await fetchWorkflowRuns(
      state.runsOctokit,
      owner,
      repo,
      cachedIds,
    );

    state.cache.set(fullName, runs);
    await state.cache.saveToDisk();

    const completed = runs.filter(
      (r) => r.status === "completed" && r.duration > 0,
    );
    const updatedDurations = updateDurationHistory(
      state.config.workflowDurations,
      completed,
    );
    if (updatedDurations) {
      state.config.workflowDurations = updatedDurations;
      await writeConfig(state.config);
    }
  } catch (err) {
    state.cache.setError(fullName, (err as Error).message);
  }
}

export function stopBackgroundRefresh(): void {
  if (refreshTimeout) {
    clearTimeout(refreshTimeout);
    refreshTimeout = null;
  }
  if (fullRefreshTimeout) {
    clearTimeout(fullRefreshTimeout);
    fullRefreshTimeout = null;
  }
  stopAutoscaler();
}

interface AutoscalePoolRuntime {
  overSince: number | null;
  cooldownUntil: number | null;
  lastActionAt: string | null;
  lastAction: ScaleAction | null;
  lastTarget: number | null;
  lastCommandOk: boolean | null;
  lastError: string | null;
}

const autoscaleRuntime = new Map<string, AutoscalePoolRuntime>();
let autoscaleStatus: AutoscaleStatus = {
  enabled: false,
  intervalSeconds: defaultAutoscaleConfig.intervalSeconds,
  running: false,
  checkedAt: null,
  error: null,
  pools: [],
};
let autoscaleTimer: ReturnType<typeof setInterval> | null = null;
let autoscaleCycle: Promise<AutoscaleStatus> | null = null;

function getAutoscaleRuntime(key: string): AutoscalePoolRuntime {
  let runtime = autoscaleRuntime.get(key);
  if (!runtime) {
    runtime = {
      overSince: null,
      cooldownUntil: null,
      lastActionAt: null,
      lastAction: null,
      lastTarget: null,
      lastCommandOk: null,
      lastError: null,
    };
    autoscaleRuntime.set(key, runtime);
  }
  return runtime;
}

function currentAutoscaleConfig(): AutoscaleConfig {
  if (!state?.config.autoscale) {
    return { ...defaultAutoscaleConfig, pools: [] };
  }
  return state.config.autoscale;
}

function idlePoolStatus(
  pool: AutoscalePoolConfig,
  reason: string,
): AutoscalePoolStatus {
  const runtime = getAutoscaleRuntime(buildPoolKey(pool.repo, pool.label));
  return {
    repo: pool.repo,
    label: pool.label,
    enabled: pool.enabled,
    min: pool.min,
    max: pool.max,
    idleTimeoutSeconds: pool.idleTimeoutSeconds,
    target: 0,
    online: 0,
    idle: 0,
    busy: 0,
    offline: 0,
    total: 0,
    queued: 0,
    running: 0,
    action: "hold",
    reason: pool.enabled ? reason : "Pool autoscaling is disabled",
    error: null,
    lastActionAt: runtime.lastActionAt,
    lastAction: runtime.lastAction,
    lastTarget: runtime.lastTarget,
    lastCommandOk: runtime.lastCommandOk,
  };
}

export function getAutoscaleStatus(): AutoscaleStatus {
  return autoscaleStatus;
}

export function stopAutoscaler(): void {
  if (autoscaleTimer) {
    clearInterval(autoscaleTimer);
    autoscaleTimer = null;
  }
}

function syncAutoscalerSchedule(): void {
  stopAutoscaler();
  const config = currentAutoscaleConfig();
  autoscaleStatus = {
    enabled: config.enabled,
    intervalSeconds: config.intervalSeconds,
    running: false,
    checkedAt: autoscaleStatus.checkedAt,
    error: config.enabled ? null : "Autoscaling is disabled",
    pools: config.pools.map((pool) =>
      idlePoolStatus(
        pool,
        config.enabled
          ? "Waiting for first reconcile"
          : "Autoscaling is disabled",
      ),
    ),
  };
  if (!state || !config.enabled) return;
  if (!config.pools.some((pool) => pool.enabled)) return;
  autoscaleTimer = setInterval(() => {
    void reconcileAutoscaling();
  }, config.intervalSeconds * 1000);
  void reconcileAutoscaling();
}

export function reconcileAutoscaling(): Promise<AutoscaleStatus> {
  if (!state) return Promise.resolve(autoscaleStatus);
  if (autoscaleCycle) return autoscaleCycle;
  autoscaleCycle = doReconcileAutoscaling().finally(() => {
    autoscaleCycle = null;
  });
  return autoscaleCycle;
}

async function doReconcileAutoscaling(): Promise<AutoscaleStatus> {
  const current = state;
  if (!current) return autoscaleStatus;
  const config = currentAutoscaleConfig();
  const checkedAt = new Date().toISOString();
  if (!config.enabled) {
    autoscaleStatus = {
      enabled: false,
      intervalSeconds: config.intervalSeconds,
      running: false,
      checkedAt,
      error: "Autoscaling is disabled",
      pools: config.pools.map((pool) =>
        idlePoolStatus(pool, "Autoscaling is disabled"),
      ),
    };
    return autoscaleStatus;
  }
  autoscaleStatus = {
    ...autoscaleStatus,
    enabled: true,
    intervalSeconds: config.intervalSeconds,
    running: true,
    error: null,
  };
  try {
    const checkedRateLimit = await fetchRateLimit(current.octokit).catch(
      () => null,
    );
    if (checkedRateLimit) {
      current.rateLimit = { ...checkedRateLimit, checkedAt: new Date() };
    }
    if (
      current.rateLimit &&
      current.rateLimit.remaining <= current.config.rateLimitFloor
    ) {
      autoscaleStatus = {
        enabled: true,
        intervalSeconds: config.intervalSeconds,
        running: false,
        checkedAt,
        error: "Rate limit floor reached; autoscaling skipped",
        pools: config.pools.map((pool) =>
          idlePoolStatus(pool, "Rate limit floor reached"),
        ),
      };
      return autoscaleStatus;
    }

    const runners = await getRunners(false);
    const runnersByRepo = new Map(
      runners.repos.map((entry) => [entry.repo, entry]),
    );
    const repoJobs = new Map<
      string,
      { jobs: ActiveJob[]; error: string | null }
    >();
    const enabledRepos = Array.from(
      new Set(
        config.pools.filter((pool) => pool.enabled).map((pool) => pool.repo),
      ),
    );
    for (const repo of enabledRepos) {
      if (
        current.config.repos.length > 0 &&
        !current.config.repos.includes(repo)
      ) {
        repoJobs.set(repo, {
          jobs: [],
          error: "Repository is not watched by this panel",
        });
        continue;
      }
      const [owner, name] = repo.split("/");
      try {
        repoJobs.set(repo, {
          jobs: await fetchActiveJobsForRepo(current.runsOctokit, owner, name),
          error: null,
        });
      } catch (err) {
        repoJobs.set(repo, {
          jobs: [],
          error: (err as Error).message || "Failed to fetch queued jobs",
        });
      }
    }

    const statusPools: AutoscalePoolStatus[] = [];
    for (const poolConfig of config.pools) {
      const key = buildPoolKey(poolConfig.repo, poolConfig.label);
      const runtime = getAutoscaleRuntime(key);
      const repoRunners = runnersByRepo.get(poolConfig.repo);
      const runnerPool = scopeRunnerPool(
        repoRunners?.pools.find(
          (pool) => pool.label.toLowerCase() === poolConfig.label.toLowerCase(),
        ) ?? null,
        current.config.instanceId,
      );
      const runnerError = repoRunners
        ? repoRunners.error
        : "Repository is not in the watched runner list";
      const jobsInfo = repoJobs.get(poolConfig.repo);
      const jobs = jobsInfo?.jobs ?? [];
      const now = Date.now();
      const plan = planPoolScale({
        config: poolConfig,
        jobs,
        pool: runnerPool,
        now,
        overSince: runtime.overSince,
        cooldownUntil: runtime.cooldownUntil,
      });
      let error: string | null = null;
      let action = plan.action;
      let reason = plan.reason;
      let execute = plan.execute;
      if (!poolConfig.enabled) {
        action = "hold";
        reason = "Pool autoscaling is disabled";
        execute = false;
      } else if (runnerError) {
        error = runnerError;
        action = "hold";
        reason = "Runner list unavailable";
        execute = false;
      } else if (!jobsInfo || jobsInfo.error) {
        error = jobsInfo?.error ?? "Queue unavailable";
        action = "hold";
        reason = "Queue unavailable";
        execute = false;
      }
      if (execute) {
        const result = await runScaleCommand(
          poolConfig.scaleCommand,
          buildScaleEnvironment(poolConfig, plan, current.config.instanceId),
        );
        const at = new Date().toISOString();
        runtime.lastActionAt = at;
        runtime.lastAction = plan.action;
        runtime.lastTarget = plan.target;
        runtime.lastCommandOk = result.ok;
        if (result.ok) {
          runtime.cooldownUntil =
            now +
            (plan.action === "scale-up"
              ? SCALE_UP_COOLDOWN_MS
              : SCALE_DOWN_COOLDOWN_MS);
          runtime.overSince = null;
          runtime.lastError = null;
        } else {
          runtime.lastError = result.timedOut
            ? "Scale command timed out"
            : `Scale command exited with code ${result.exitCode ?? "unknown"}`;
          error = runtime.lastError;
          runtime.overSince = plan.overSince;
        }
      } else {
        runtime.overSince = plan.overSince;
      }
      statusPools.push({
        repo: poolConfig.repo,
        label: poolConfig.label,
        enabled: poolConfig.enabled,
        min: poolConfig.min,
        max: poolConfig.max,
        idleTimeoutSeconds: poolConfig.idleTimeoutSeconds,
        target: plan.target,
        online: plan.online,
        idle: plan.idle,
        busy: plan.busy,
        offline: plan.offline,
        total: plan.total,
        queued: plan.queued,
        running: plan.running,
        action,
        reason,
        error: error ?? runtime.lastError,
        lastActionAt: runtime.lastActionAt,
        lastAction: runtime.lastAction,
        lastTarget: runtime.lastTarget,
        lastCommandOk: runtime.lastCommandOk,
      });
    }
    autoscaleStatus = {
      enabled: true,
      intervalSeconds: config.intervalSeconds,
      running: false,
      checkedAt,
      error: null,
      pools: statusPools,
    };
  } catch (err) {
    autoscaleStatus = {
      enabled: config.enabled,
      intervalSeconds: config.intervalSeconds,
      running: false,
      checkedAt,
      error: (err as Error).message || "Autoscaling failed",
      pools: config.pools.map((pool) =>
        idlePoolStatus(pool, "Autoscaling failed"),
      ),
    };
  }
  stateEvents.emit("autoscaling");
  return autoscaleStatus;
}

export function __setStateForTests(s: AppState | null): void {
  state = s;
  if (s === null) {
    stopAutoscaler();
    runnerErrors.clear();
    runnersPromise = null;
    autoscaleRuntime.clear();
    autoscaleCycle = null;
    autoscaleStatus = {
      enabled: false,
      intervalSeconds: defaultAutoscaleConfig.intervalSeconds,
      running: false,
      checkedAt: null,
      error: null,
      pools: [],
    };
  }
}

export async function refreshAvailableRepos(): Promise<void> {
  if (!state) return;

  const discovered = await fetchUserRepos(state.octokit, true);
  const discoveredSet = new Set(discovered);
  const selectedOnly = state.config.repos.filter(
    (repo) => !discoveredSet.has(repo),
  );
  state.config.availableRepos = [...discovered, ...selectedOnly];
  await writeConfig(state.config);
}

export async function updateConfig(updates: Partial<AppConfig>): Promise<void> {
  if (!state) return;

  if (updates.repos) {
    const keep = new Set(updates.repos);
    for (const [repo] of state.cache.entries()) {
      if (!keep.has(repo)) {
        state.cache.delete(repo);
      }
    }
    await state.cache.saveToDisk();
  }

  state.config = { ...state.config, ...updates };
  if (updates.repos !== undefined) state.runnersCache = null;
  await writeConfig(state.config);
  if (updates.autoscale !== undefined) syncAutoscalerSchedule();
}
