<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref } from "vue";
import type {
  AutoscaleConfig,
  AutoscalePoolConfig,
  AutoscalePoolStatus,
  AutoscaleStatus,
  RunnerInfo,
  RunnersResponse,
  WorkflowRun,
} from "../../types.js";
import { formatDuration, relativeTime } from "../../types.js";
import StatusBadge from "../components/StatusBadge.vue";
import { useNow } from "../composables/useNow.js";
import type { useWorkflows } from "../composables/useWorkflows";

const workflows = inject<ReturnType<typeof useWorkflows>>("workflows")!;
const now = useNow();

const data = ref<RunnersResponse | null>(null);
const loading = ref(true);
const refreshing = ref(false);
const error = ref<string | null>(null);
const autoscaleConfig = ref<AutoscaleConfig | null>(null);
const autoscaleStatus = ref<AutoscaleStatus | null>(null);
const autoscaleLoading = ref(true);
const autoscaleSaving = ref(false);
const reconciling = ref(false);
const autoscaleError = ref<string | null>(null);
const editingAutoscale = ref(false);
const draftAutoscale = ref<AutoscaleConfig>({
  enabled: false,
  intervalSeconds: 30,
  pools: [],
});
let timer: ReturnType<typeof setInterval> | null = null;
let requestSeq = 0;
let controller: AbortController | null = null;

async function load(force = false) {
  const seq = ++requestSeq;
  if (force) refreshing.value = true;
  if (force && controller) controller.abort();
  const currentController = new AbortController();
  controller = currentController;
  try {
    const res = await fetch(`/api/runners${force ? "?refresh=1" : ""}`, {
      signal: currentController.signal,
    });
    const body = await res.json().catch(() => null);
    if (seq !== requestSeq) return;
    if (!res.ok) {
      throw new Error(
        (body as { error?: string } | null)?.error ??
          `Failed to load runners (${res.status})`,
      );
    }
    data.value = body as RunnersResponse;
    error.value = null;
  } catch (err) {
    if (seq !== requestSeq || (err as Error).name === "AbortError") return;
    error.value = (err as Error).message;
  } finally {
    if (seq === requestSeq) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

async function loadAutoscale() {
  try {
    const res = await fetch("/api/autoscaling");
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(
        (body as { error?: string } | null)?.error ??
          `Failed to load autoscaling (${res.status})`,
      );
    }
    const parsed = body as {
      config: AutoscaleConfig;
      status: AutoscaleStatus;
    };
    autoscaleConfig.value = parsed.config;
    autoscaleStatus.value = parsed.status;
    autoscaleError.value = null;
  } catch (err) {
    autoscaleError.value = (err as Error).message;
  } finally {
    autoscaleLoading.value = false;
  }
}

function beginEditAutoscale() {
  if (!autoscaleConfig.value) return;
  draftAutoscale.value = {
    enabled: autoscaleConfig.value.enabled,
    intervalSeconds: autoscaleConfig.value.intervalSeconds,
    pools: autoscaleConfig.value.pools.map((pool) => ({ ...pool })),
  };
  editingAutoscale.value = true;
  autoscaleError.value = null;
}

function addPool() {
  const repo =
    data.value?.repos[0]?.repo ?? autoscaleConfig.value?.pools[0]?.repo ?? "";
  draftAutoscale.value.pools.push({
    repo,
    label: "",
    enabled: true,
    min: 0,
    max: 1,
    idleTimeoutSeconds: 60,
    scaleCommand: "",
  });
}

function removePool(index: number) {
  draftAutoscale.value.pools.splice(index, 1);
}

async function saveAutoscale() {
  autoscaleSaving.value = true;
  autoscaleError.value = null;
  try {
    const res = await fetch("/api/autoscaling", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draftAutoscale.value),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const details = (body as { details?: string[] } | null)?.details;
      const message =
        (body as { error?: string } | null)?.error ??
        `Failed to save autoscaling (${res.status})`;
      throw new Error(
        details?.length ? `${message}: ${details.join("; ")}` : message,
      );
    }
    const parsed = body as {
      config: AutoscaleConfig;
      status: AutoscaleStatus;
    };
    autoscaleConfig.value = parsed.config;
    autoscaleStatus.value = parsed.status;
    editingAutoscale.value = false;
    void loadAutoscale();
  } catch (err) {
    autoscaleError.value = (err as Error).message;
  } finally {
    autoscaleSaving.value = false;
  }
}

async function reconcileNow() {
  reconciling.value = true;
  autoscaleError.value = null;
  try {
    const res = await fetch("/api/autoscaling/reconcile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(
        (body as { error?: string } | null)?.error ??
          `Reconcile failed (${res.status})`,
      );
    }
    autoscaleStatus.value = (body as { status: AutoscaleStatus }).status;
  } catch (err) {
    autoscaleError.value = (err as Error).message;
  } finally {
    reconciling.value = false;
  }
}

function statusFor(pool: AutoscalePoolConfig): AutoscalePoolStatus | null {
  return (
    autoscaleStatus.value?.pools.find(
      (status) =>
        status.repo === pool.repo &&
        status.label.toLowerCase() === pool.label.toLowerCase(),
    ) ?? null
  );
}

const autoscaleRows = computed(() =>
  (autoscaleConfig.value?.pools ?? []).map((pool) => ({
    pool,
    status: statusFor(pool),
  })),
);

const repoOptions = computed(() => {
  const repos = new Set<string>();
  for (const entry of data.value?.repos ?? []) repos.add(entry.repo);
  for (const pool of autoscaleConfig.value?.pools ?? []) repos.add(pool.repo);
  return Array.from(repos).sort();
});

const activeRuns = computed(() => {
  const runs: WorkflowRun[] = [];
  for (const group of workflows.groups.value) {
    for (const run of group.runs) {
      if (run.status !== "completed") runs.push(run);
    }
  }
  return runs.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
});
const queuedRuns = computed(() =>
  activeRuns.value.filter((run) => run.status !== "in_progress"),
);
const runningRuns = computed(() =>
  activeRuns.value.filter((run) => run.status === "in_progress"),
);

function hasLocalRun(run: WorkflowRun): boolean {
  return typeof run.runId === "number" && run.runId > 0;
}

function runLink(run: WorkflowRun): string {
  const [owner, repo] = run.repo.split("/");
  return `/runs/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${run.runId}`;
}

function runKey(run: WorkflowRun): string {
  return `${run.repo}:${run.runId}:${run.createdAt}`;
}

function waitDuration(run: WorkflowRun): string {
  const base = run.status === "in_progress" ? run.startedAt : run.createdAt;
  return formatDuration(Math.max(0, now.value - new Date(base).getTime()));
}

function runnerState(runner: RunnerInfo): string {
  if (runner.status !== "online") return "offline";
  return runner.busy ? "busy" : "idle";
}

function pct(value: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((value / total) * 100)}%`;
}

function repoSummary(repo: {
  summary: { idle: number; busy: number; offline: number };
}): string {
  return `${repo.summary.idle} idle \u00b7 ${repo.summary.busy} busy \u00b7 ${repo.summary.offline} offline`;
}

onMounted(() => {
  void load();
  void loadAutoscale();
  timer = setInterval(() => {
    if (!refreshing.value) void load();
    void loadAutoscale();
  }, 30_000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
  controller?.abort();
});
</script>

<template>
  <div class="runners-page">
    <div class="page-title-row">
      <div>
        <h2>Runner pools</h2>
        <p class="hint">
          Self-hosted runners registered on the watched repositories, grouped by
          pool label. Elastic runner containers appear here as they come online.
        </p>
      </div>
      <div class="page-title-actions">
        <span v-if="data" class="hint" :title="data.checkedAt"
          >Updated {{ relativeTime(data.checkedAt) }}</span
        >
        <button
          type="button"
          class="btn-small"
          :disabled="refreshing"
          @click="load(true)"
        >
          {{ refreshing ? "Refreshing..." : "Refresh runners" }}
        </button>
      </div>
    </div>

    <div v-if="error" class="dispatch-result dispatch-error">
      {{ error }}
    </div>

    <section class="autoscale-section">
      <div class="section-title-row">
        <div>
          <h3>Autoscaling</h3>
          <p class="hint">
            Watches queued jobs per runner pool and runs the pool's scale
            command when capacity should change.
          </p>
        </div>
        <div class="page-title-actions">
          <span v-if="autoscaleStatus?.checkedAt" class="hint"
            >Checked {{ relativeTime(autoscaleStatus.checkedAt) }}</span
          >
          <button
            type="button"
            class="btn-small"
            :disabled="reconciling || !autoscaleConfig?.enabled"
            @click="reconcileNow"
          >
            {{ reconciling ? "Reconciling..." : "Reconcile now" }}
          </button>
          <button
            type="button"
            class="btn-small"
            @click="
              editingAutoscale
                ? (editingAutoscale = false)
                : beginEditAutoscale()
            "
          >
            {{ editingAutoscale ? "Close editor" : "Edit policies" }}
          </button>
        </div>
      </div>

      <div
        v-if="autoscaleError"
        class="dispatch-result dispatch-error"
        role="alert"
      >
        {{ autoscaleError }}
      </div>

      <div v-if="autoscaleStatus" class="autoscale-summary">
        <span
          class="autoscale-state"
          :class="
            autoscaleStatus.enabled ? 'autoscale-enabled' : 'autoscale-disabled'
          "
          >{{ autoscaleStatus.enabled ? "Enabled" : "Disabled" }}</span
        >
        <span class="hint"
          >Every
          {{
            autoscaleConfig?.intervalSeconds ?? autoscaleStatus.intervalSeconds
          }}s · {{ autoscaleStatus.running ? "reconciling" : "idle" }}</span
        >
        <span v-if="autoscaleStatus.error" class="autoscale-error">{{
          autoscaleStatus.error
        }}</span>
      </div>

      <div v-if="autoscaleLoading && !autoscaleStatus" class="loading">
        Loading autoscaling...
      </div>
      <template v-else>
        <form
          v-if="editingAutoscale"
          class="autoscale-editor"
          @submit.prevent="saveAutoscale"
        >
          <div class="autoscale-global-row">
            <label class="check-label"
              ><input type="checkbox" v-model="draftAutoscale.enabled" /> Enable
              autoscaling</label
            >
            <label
              >Interval (seconds)
              <input
                type="number"
                v-model.number="draftAutoscale.intervalSeconds"
                min="10"
                max="3600"
                required
            /></label>
          </div>
          <div v-if="draftAutoscale.pools.length === 0" class="empty-card">
            No runner pool policies yet. Add one to start scaling.
          </div>
          <div v-else class="table-wrap">
            <table class="data-table autoscale-edit-table">
              <thead>
                <tr>
                  <th>Repository</th>
                  <th>Pool label</th>
                  <th>Enabled</th>
                  <th>Min</th>
                  <th>Max</th>
                  <th>Idle timeout (s)</th>
                  <th>Scale command</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(pool, index) in draftAutoscale.pools" :key="index">
                  <td>
                    <input
                      v-model="pool.repo"
                      list="autoscale-repos"
                      placeholder="owner/repo"
                      aria-label="Repository"
                      required
                    />
                  </td>
                  <td>
                    <input
                      v-model="pool.label"
                      placeholder="ci-checks"
                      aria-label="Pool label"
                      required
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      v-model="pool.enabled"
                      aria-label="Enabled"
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      v-model.number="pool.min"
                      min="0"
                      max="1000"
                      aria-label="Minimum runners"
                      required
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      v-model.number="pool.max"
                      min="0"
                      max="1000"
                      aria-label="Maximum runners"
                      required
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      v-model.number="pool.idleTimeoutSeconds"
                      min="0"
                      max="86400"
                      aria-label="Idle timeout seconds"
                      required
                    />
                  </td>
                  <td>
                    <input
                      v-model="pool.scaleCommand"
                      placeholder="node scripts/scale-pool.mjs"
                      aria-label="Scale command"
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      class="btn-small btn-danger"
                      @click="removePool(index)"
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <datalist id="autoscale-repos">
            <option v-for="repo in repoOptions" :key="repo" :value="repo" />
          </datalist>
          <div class="autoscale-editor-actions">
            <button type="button" class="btn-small" @click="addPool">
              Add pool policy
            </button>
            <button
              type="submit"
              class="btn-small btn-primary"
              :disabled="autoscaleSaving"
            >
              {{ autoscaleSaving ? "Saving..." : "Save policies" }}
            </button>
          </div>
        </form>
        <template v-else>
          <div
            v-if="!autoscaleConfig || autoscaleConfig.pools.length === 0"
            class="empty-card"
          >
            No autoscaling policies configured.
          </div>
          <div v-else class="table-wrap">
            <table class="data-table autoscale-status-table">
              <thead>
                <tr>
                  <th>Repository</th>
                  <th>Pool</th>
                  <th>Target</th>
                  <th>Capacity</th>
                  <th>Demand</th>
                  <th>Action</th>
                  <th>Last action</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in autoscaleRows"
                  :key="row.pool.repo + ':' + row.pool.label"
                >
                  <td>{{ row.pool.repo }}</td>
                  <td>
                    <code>{{ row.pool.label }}</code>
                    <span v-if="!row.pool.enabled" class="hint"> disabled</span>
                  </td>
                  <td>
                    {{ row.status?.target ?? 0 }}
                    <span class="hint"
                      >(min {{ row.pool.min }}, max {{ row.pool.max }})</span
                    >
                  </td>
                  <td>
                    <template v-if="row.status">
                      {{ row.status.online }} online
                      <span class="hint"
                        >{{ row.status.idle }} idle · {{ row.status.busy }} busy
                        · {{ row.status.offline }} offline</span
                      >
                    </template>
                    <template v-else>—</template>
                  </td>
                  <td>
                    <template v-if="row.status">
                      {{ row.status.queued }} queued ·
                      {{ row.status.running }} running
                    </template>
                    <template v-else>—</template>
                  </td>
                  <td>
                    <template v-if="row.status">
                      <span
                        class="autoscale-action"
                        :class="`autoscale-action-${row.status.action}`"
                        >{{ row.status.action }}</span
                      >
                      <span class="hint autoscale-reason">{{
                        row.status.reason
                      }}</span>
                      <div v-if="row.status.error" class="autoscale-error">
                        {{ row.status.error }}
                      </div>
                    </template>
                    <span v-else class="hint">No status yet</span>
                  </td>
                  <td>
                    <template v-if="row.status && row.status.lastActionAt">
                      <span
                        >{{ row.status.lastAction }} →
                        {{ row.status.lastTarget }}</span
                      >
                      <span class="hint">
                        · {{ relativeTime(row.status.lastActionAt) }}</span
                      >
                      <span
                        v-if="row.status.lastCommandOk === false"
                        class="autoscale-error"
                      >
                        · failed</span
                      >
                    </template>
                    <span v-else class="hint">—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </template>
    </section>

    <section class="queue-section">
      <div class="section-title-row">
        <h3>Queued runs</h3>
        <span class="hint">{{ queuedRuns.length }} waiting</span>
      </div>
      <div v-if="queuedRuns.length === 0" class="empty-card">
        No runs are waiting for a runner.
      </div>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Workflow</th>
              <th>Repository</th>
              <th>Branch</th>
              <th>Commit</th>
              <th>Status</th>
              <th>Waiting</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="run in queuedRuns" :key="runKey(run)">
              <td>
                <router-link v-if="hasLocalRun(run)" :to="runLink(run)">{{
                  run.workflowName
                }}</router-link>
                <a v-else :href="run.htmlUrl" target="_blank" rel="noopener">{{
                  run.workflowName
                }}</a>
              </td>
              <td>{{ run.repo }}</td>
              <td>
                <code>{{ run.branch }}</code>
              </td>
              <td>
                <code>{{ run.commitSha }}</code>
              </td>
              <td><StatusBadge :run="run" /></td>
              <td>{{ waitDuration(run) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="section-title-row">
        <h3>Running now</h3>
        <span class="hint">{{ runningRuns.length }} running</span>
      </div>
      <div v-if="runningRuns.length === 0" class="empty-card">
        No runs are executing right now.
      </div>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Workflow</th>
              <th>Repository</th>
              <th>Branch</th>
              <th>Commit</th>
              <th>Status</th>
              <th>Running for</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="run in runningRuns" :key="runKey(run)">
              <td>
                <router-link v-if="hasLocalRun(run)" :to="runLink(run)">{{
                  run.workflowName
                }}</router-link>
                <a v-else :href="run.htmlUrl" target="_blank" rel="noopener">{{
                  run.workflowName
                }}</a>
              </td>
              <td>{{ run.repo }}</td>
              <td>
                <code>{{ run.branch }}</code>
              </td>
              <td>
                <code>{{ run.commitSha }}</code>
              </td>
              <td><StatusBadge :run="run" /></td>
              <td>{{ waitDuration(run) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <div v-if="loading && !data" class="loading">Loading runner pools...</div>

    <section v-else-if="data" class="pool-repos">
      <p v-if="data.repos.length === 0" class="empty-card">
        No repositories are selected. Add repositories in Settings first.
      </p>
      <div
        v-for="repoData in data.repos"
        :key="repoData.repo"
        class="repo-pools"
      >
        <div class="section-title-row">
          <h3>{{ repoData.repo }}</h3>
          <span v-if="!repoData.error" class="hint">
            {{ repoSummary(repoData) }}
          </span>
        </div>

        <div
          v-if="repoData.error"
          class="dispatch-result dispatch-error"
          role="alert"
        >
          {{ repoData.error }}
        </div>

        <template v-else>
          <div v-if="repoData.pools.length > 0" class="pool-grid">
            <div
              v-for="pool in repoData.pools"
              :key="pool.label"
              class="pool-card"
              :data-pool="pool.label"
            >
              <div class="pool-card-header">
                <strong>{{ pool.label }}</strong>
                <span class="hint"
                  >{{ pool.total }} runner{{
                    pool.total === 1 ? "" : "s"
                  }}</span
                >
              </div>
              <div class="pool-counts">
                <span class="pool-count">
                  <span class="pool-dot dot-idle"></span>{{ pool.idle }} idle
                </span>
                <span class="pool-count">
                  <span class="pool-dot dot-busy"></span>{{ pool.busy }} busy
                </span>
                <span class="pool-count">
                  <span class="pool-dot dot-offline"></span>{{ pool.offline }}
                  offline
                </span>
              </div>
              <div
                class="pool-bar"
                role="img"
                :aria-label="`${pool.label}: ${pool.idle} idle, ${pool.busy} busy, ${pool.offline} offline`"
              >
                <span
                  v-if="pool.idle > 0"
                  class="pool-bar-idle"
                  :style="{ width: pct(pool.idle, pool.total) }"
                ></span>
                <span
                  v-if="pool.busy > 0"
                  class="pool-bar-busy"
                  :style="{ width: pct(pool.busy, pool.total) }"
                ></span>
                <span
                  v-if="pool.offline > 0"
                  class="pool-bar-offline"
                  :style="{ width: pct(pool.offline, pool.total) }"
                ></span>
              </div>
            </div>
          </div>

          <div v-if="repoData.runners.length === 0" class="empty-card">
            No self-hosted runners are registered for this repository.
          </div>
          <div v-else class="table-wrap">
            <table class="data-table runner-table">
              <thead>
                <tr>
                  <th>Runner</th>
                  <th>Status</th>
                  <th>Labels</th>
                  <th>Version</th>
                  <th>Ephemeral</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="runner in repoData.runners" :key="runner.id">
                  <td>
                    <code>{{ runner.name }}</code>
                    <span class="hint runner-os">{{ runner.os }}</span>
                  </td>
                  <td>
                    <span
                      class="runner-status"
                      :class="`runner-${runnerState(runner)}`"
                    >
                      {{ runnerState(runner) }}
                    </span>
                  </td>
                  <td class="runner-labels">
                    <code v-for="label in runner.labels" :key="label">{{
                      label
                    }}</code>
                  </td>
                  <td>{{ runner.version ?? "\u2014" }}</td>
                  <td>{{ runner.ephemeral ? "Yes" : "\u2014" }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>
    </section>
  </div>
</template>
