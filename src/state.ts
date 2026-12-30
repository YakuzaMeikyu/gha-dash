import type { Octokit } from "@octokit/rest";
import { EventEmitter } from "node:events";
import { Cache } from "./services/cache.js";
import { envRepos, readConfig, writeConfig } from "./services/config.js";
import { EtagCache, installEtagHook } from "./services/etagCache.js";
import type { RepoStats } from "./services/github.js";
import {
  createOctokit,
  createRunsOctokit,
  extractToken,
  fetchActiveWorkflowIds,
  fetchAllRuns,
  fetchRateLimit,
  fetchRepoMeta,
  fetchRepoStats,
  fetchUserRepos,
  fetchWorkflowRuns,
} from "./services/github.js";
import { fetchRunnersForRepos } from "./services/runners.js";
import {
  computeNextRefresh,
  updateDurationHistory,
} from "./services/scheduler.js";
import {
  normalizeCachedRun,
  type AppConfig,
  type RepoRunners,
  type RunnersResponse,
  type WorkflowRun,
} from "./types.js";

export interface AppState {
  config: AppConfig;
  /** Cached client for repository/workflow metadata and rate-limit calls. */
  octokit: Octokit;
  /** Uncached client used only for current Actions-run state. */
  runsOctokit: Octokit;
  /** Token used for raw GitHub requests such as job-log downloads. */
  token: string;
  etagCache: EtagCache;
  username: string;
  cache: Cache<WorkflowRun[]>;
  repoStats: Map<string, RepoStats>;
  /**
   * Active (non-deleted) workflow IDs per repo, captured during the most
   * recent full refresh. Used by refreshRepoActive() to filter out runs for
   * deleted workflows without re-fetching the workflow list every poll.
   */
  workflowIds: Map<string, Set<number>>;
  rateLimit: { remaining: number; limit: number; checkedAt: Date } | null;
  /** Short-lived cache for repository self-hosted runner listings. */
  runnersCache: RunnersResponse | null;
}

let state: AppState | null = null;
export let refreshing = false;

/** Emits "refreshed" when a background refresh cycle completes. */
export const stateEvents = new EventEmitter();
let refreshPromise: Promise<void> | null = null;
let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
let fullRefreshTimeout: ReturnType<typeof setTimeout> | null = null;
const BASELINE_COUNTED_CALLS_PER_REPO = 2;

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
  const pinnedRepos = envRepos();
  if (pinnedRepos) {
    config.availableRepos = Array.from(
      new Set([...config.availableRepos, ...pinnedRepos]),
    );
  }

  const cache = new Cache<WorkflowRun[]>(config.refreshInterval);

  const loaded = await cache.loadFromDisk();
  if (loaded) {
    // Prune cache to only repos in config (if configured)
    if (config.repos.length > 0) {
      const keep = new Set(config.repos);
      for (const [repo] of cache.entries()) {
        if (!keep.has(repo)) cache.delete(repo);
      }
    }
    // Fill fields introduced after an older cache was written (runId, event,
    // actor, runNumber) so restored runs keep working until the next refresh.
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
    repoStats: new Map(),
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

/**
 * List self-hosted runners for the configured repositories. Results are cached
 * briefly, in-flight requests are shared, rate-limit floor is respected and
 * repositories that refuse runner access are skipped for a few minutes instead
 * of being retried on every poll.
 */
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

/**
 * Refresh all repos. If a refresh is already in flight, returns the existing
 * promise so callers can await its completion rather than silently no-op.
 */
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

  // Cancel any in-flight active refresh to prevent concurrent config writes
  if (refreshTimeout) {
    clearTimeout(refreshTimeout);
    refreshTimeout = null;
  }

  try {
    // Check rate limit before doing anything
    try {
      state.rateLimit = {
        ...(await fetchRateLimit(state.octokit)),
        checkedAt: new Date(),
      };
    } catch {
      // Can't check rate limit — proceed cautiously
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

    // Discover available repos if we haven't yet
    if (state.config.availableRepos.length === 0) {
      const discovered = await fetchUserRepos(state.octokit);
      state.config.availableRepos = discovered;
      // First-run: also select all discovered repos
      if (state.config.repos.length === 0) {
        state.config.repos = discovered;
      }
      await writeConfig(state.config);
      console.log(`Discovered ${discovered.length} repos, saved to config`);
    }

    const repos = state.config.repos;

    // Calculate how many repos we can afford to refresh this cycle
    const maxRepos = computeBudget(state, repos.length);

    const { runs, stats, errors, discoveredBranches, workflowIds } =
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

    for (const [repo, repoStats] of stats) {
      state.repoStats.set(repo, repoStats);
    }

    // Capture active workflow IDs so refreshRepoActive can filter deleted
    // workflows without re-fetching the workflow list every active poll.
    for (const [repo, ids] of workflowIds) {
      state.workflowIds.set(repo, ids);
    }

    for (const [repo, message] of errors) {
      state.cache.setError(repo, message);
    }

    // Persist newly discovered branches and workflow durations to config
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

    // Update rate limit after the fetch
    try {
      state.rateLimit = {
        ...(await fetchRateLimit(state.octokit)),
        checkedAt: new Date(),
      };
      const noEtag = state.etagCache.noEtagResponses();
      const noEtagSuffix = noEtag > 0 ? ` (${noEtag} without etag!)` : "";
      console.log(
        `Refreshed ${runs.size} repos. API: ${state.rateLimit.remaining}/${state.rateLimit.limit} remaining. ETag cache: ${state.etagCache.hits()} hits / ${state.etagCache.misses()} misses${noEtagSuffix} (${state.etagCache.size()} entries)`,
      );
    } catch {
      // Non-critical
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

/**
 * Compute how many repos we can refresh this cycle based on rate limit budget.
 * Full refresh spends at least two counted calls per repo: PR stats and runs.
 * Active runs add check-suite calls after the baseline budget is calculated;
 * other repo/workflow requests are conditional and count only on ETag misses.
 * Returns undefined if no budget constraint applies (fetch all).
 */
export function computeBudget(
  state: AppState,
  totalRepos: number,
): number | undefined {
  if (!state.rateLimit) return undefined;

  const { remaining, limit } = state.rateLimit;
  const floor = state.config.rateLimitFloor;
  const pct = state.config.rateBudgetPct / 100;

  // Available = what we're willing to spend this cycle
  const budgetFromPct = Math.floor(limit * pct);
  const available = Math.min(remaining - floor, budgetFromPct);

  const affordableRepos = Math.floor(
    available / BASELINE_COUNTED_CALLS_PER_REPO,
  );

  if (affordableRepos >= totalRepos) return undefined; // Can afford all repos
  if (available <= 0) return 0;

  return affordableRepos;
}

export function startBackgroundRefresh(): void {
  if (!state) return;

  // Skip immediate refresh if disk cache is fresh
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
}

/** Schedule the next full refresh (all repos) on the configured interval. */
function scheduleFullRefresh(): void {
  if (!state) return;
  if (fullRefreshTimeout) clearTimeout(fullRefreshTimeout);

  const configuredIntervalMs = state.config.refreshInterval * 1000;

  fullRefreshTimeout = setTimeout(() => {
    refreshRuns(); // reschedules via doRefresh's finally block
  }, configuredIntervalMs);
}

/**
 * Schedule a targeted refresh for only repos with active runs. If no repos
 * have active runs, no timer is set (the full refresh handles idle mode).
 */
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

  if (activeRepos.length === 0) return; // idle — full refresh timer handles it

  console.log(
    `Active runs in ${activeRepos.length} repo(s), targeted refresh in ${Math.round(delayMs / 1000)}s`,
  );

  refreshTimeout = setTimeout(async () => {
    for (const repo of activeRepos) {
      if (refreshing) break; // full refresh took over — bail out
      await refreshRepoActive(repo);
    }
    if (!refreshing) {
      stateEvents.emit("refreshed");
      scheduleActiveRefresh(); // reschedule for next check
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

/** Refresh a single repo on demand (e.g. from the refresh button) */
export async function refreshRepo(fullName: string): Promise<void> {
  if (!state) return;

  const [owner, repo] = fullName.split("/");

  // Fetch repo metadata (branch + issue count)
  const meta = await fetchRepoMeta(state.octokit, owner, repo);
  if (!state.config.branches[fullName]) {
    state.config.branches[fullName] = meta.defaultBranch;
    await writeConfig(state.config);
  }

  try {
    const [activeIds, repoStats] = await Promise.all([
      fetchActiveWorkflowIds(state.octokit, owner, repo),
      fetchRepoStats(
        state.octokit,
        owner,
        repo,
        meta.openIssuesAndPrs,
        meta.canPush,
      ),
    ]);
    state.repoStats.set(fullName, repoStats);
    state.workflowIds.set(fullName, activeIds);

    const runs = await fetchWorkflowRuns(
      state.runsOctokit,
      owner,
      repo,
      activeIds,
    );

    state.cache.set(fullName, runs);
    await state.cache.saveToDisk();

    // Update duration history from completed runs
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

/**
 * Targeted active-poll refresh for a single repo. Only fetches workflow runs
 * — skips repo metadata, workflow list, and PR/issue stats since none of
 * those change at the active-poll cadence (every ~15s while a run is in
 * flight). Fetches runs plus the check suite for each active run, while
 * skipping repo metadata, workflow lists, and PR/issue stats.
 *
 * Uses state.workflowIds (captured during the most recent full refresh) to
 * filter out runs for deleted workflows. If a repo has no cached workflowIds
 * yet (e.g. process restart before first full refresh completed), the filter
 * is skipped — deleted workflows could appear in the result for one cycle.
 */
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
}

/**
 * TEST ONLY — replace the module-private state. Lets tests construct an
 * AppState directly and exercise refresh functions without going through the
 * full initAppState flow (which requires a real `gh` CLI). Pass null to clear.
 */
export function __setStateForTests(s: AppState | null): void {
  state = s;
}

/** Re-discover repositories without changing the user's selected repos. */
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

  // If repos changed, prune cache to only keep selected repos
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
}
