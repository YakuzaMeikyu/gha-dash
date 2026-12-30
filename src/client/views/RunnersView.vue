<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref } from "vue";
import type { RunnerInfo, RunnersResponse, WorkflowRun } from "../../types.js";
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
  timer = setInterval(() => {
    if (!refreshing.value) void load();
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
