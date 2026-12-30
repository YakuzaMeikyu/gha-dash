<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import type { WorkflowRunDetail } from "../../types.js";
import {
  displayStatus,
  formatDuration,
  formatStatusLabel,
  relativeTime,
} from "../../types.js";
import JobCard from "../components/JobCard.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { useNow } from "../composables/useNow.js";

const route = useRoute();
const now = useNow();

const owner = computed(() => String(route.params.owner));
const repo = computed(() => String(route.params.repo));
const runId = computed(() => String(route.params.runId));
const runPath = computed(
  () =>
    `/api/runs/${encodeURIComponent(owner.value)}/${encodeURIComponent(repo.value)}/${encodeURIComponent(runId.value)}`,
);
const repoPath = computed(
  () => `${encodeURIComponent(owner.value)}/${encodeURIComponent(repo.value)}`,
);

const detail = ref<WorkflowRunDetail | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const actionBusy = ref<string | null>(null);
const actionMessage = ref<string | null>(null);
const actionError = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | null = null;
let pollUntil = 0;
let reloadHandle: ReturnType<typeof setTimeout> | null = null;

const run = computed(() => detail.value?.run ?? null);
const isActive = computed(
  () => !!run.value && run.value.status !== "completed",
);
const failureConclusions = new Set([
  "failure",
  "timed_out",
  "startup_failure",
  "action_required",
]);
const canRerunAll = computed(
  () => !!run.value && run.value.status === "completed",
);
const canRerunFailed = computed(
  () =>
    !!run.value &&
    run.value.status === "completed" &&
    !!run.value.conclusion &&
    failureConclusions.has(run.value.conclusion),
);

const sortedJobs = computed(() => {
  const jobs = [...(detail.value?.jobs ?? [])];
  return jobs.sort((a, b) => {
    const at = a.startedAt ? new Date(a.startedAt).getTime() : Infinity;
    const bt = b.startedAt ? new Date(b.startedAt).getTime() : Infinity;
    return at === bt ? a.id - b.id : at - bt;
  });
});

const displayDuration = computed(() => {
  if (!run.value) return 0;
  if (run.value.status === "completed") return run.value.duration;
  return Math.max(0, now.value - new Date(run.value.startedAt).getTime());
});

async function load() {
  try {
    const res = await fetch(runPath.value);
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message =
        (body as { error?: string } | null)?.error ??
        `Failed to load run (${res.status})`;
      if (!detail.value) error.value = message;
      return;
    }
    detail.value = body as WorkflowRunDetail;
    error.value = null;
  } catch (err) {
    if (!detail.value) error.value = (err as Error).message;
  } finally {
    loading.value = false;
  }
}

function scheduleReload() {
  if (reloadHandle) clearTimeout(reloadHandle);
  reloadHandle = setTimeout(() => {
    reloadHandle = null;
    if (Date.now() < pollUntil) void load();
  }, 2000);
}

async function postAction(key: string, url: string, body?: unknown) {
  actionBusy.value = key;
  actionMessage.value = null;
  actionError.value = null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const payload = (await res.json().catch(() => null)) as {
      message?: string;
      error?: string;
    } | null;
    if (!res.ok) {
      throw new Error(payload?.error ?? `Request failed (${res.status})`);
    }
    actionMessage.value = payload?.message ?? "Done";
    // GitHub can keep reporting the previous completed state for a moment
    // after a re-run, so keep polling while the action settles.
    pollUntil = Date.now() + 60_000;
    scheduleReload();
    await load();
  } catch (err) {
    actionError.value = (err as Error).message;
  } finally {
    actionBusy.value = null;
  }
}

function rerunAll() {
  return postAction("rerun-all", `${runPath.value}/rerun`, {
    failedOnly: false,
  });
}

function rerunFailed() {
  return postAction("rerun-failed", `${runPath.value}/rerun`, {
    failedOnly: true,
  });
}

function cancelRun() {
  return postAction("cancel", `${runPath.value}/cancel`);
}

function rerunJobById(jobId: number) {
  return postAction(
    `job-${jobId}`,
    `/api/jobs/${repoPath.value}/${jobId}/rerun`,
  );
}

onMounted(() => {
  void load();
  timer = setInterval(() => {
    if (isActive.value || Date.now() < pollUntil) void load();
  }, 8000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
  if (reloadHandle) clearTimeout(reloadHandle);
});

watch([owner, repo, runId], () => {
  detail.value = null;
  loading.value = true;
  error.value = null;
  actionMessage.value = null;
  actionError.value = null;
  pollUntil = 0;
  void load();
});
</script>

<template>
  <div class="run-detail">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <router-link to="/">&larr; Actions</router-link>
      <span class="breadcrumb-sep">/</span>
      <span>{{ run?.repo ?? `${owner}/${repo}` }}</span>
      <template v-if="run">
        <span class="breadcrumb-sep">/</span>
        <span>{{ run.workflowName }} #{{ run.runNumber }}</span>
      </template>
    </nav>

    <div v-if="loading && !detail" class="loading">Loading run...</div>
    <div v-else-if="error && !detail" class="dispatch-result dispatch-error">
      {{ error }}
    </div>

    <template v-else-if="detail && run">
      <section class="run-header card">
        <div class="run-title-row">
          <h2>
            {{ run.workflowName }}
            <span class="run-number">#{{ run.runNumber }}</span>
          </h2>
          <StatusBadge :run="run" />
        </div>
        <p class="run-message">{{ run.commitMessage }}</p>
        <dl class="run-meta">
          <div>
            <dt>Branch</dt>
            <dd>
              <code>{{ run.branch }}</code>
            </dd>
          </div>
          <div>
            <dt>Commit</dt>
            <dd>
              <code>{{ run.commitSha }}</code>
            </dd>
          </div>
          <div>
            <dt>Event</dt>
            <dd>{{ run.event }}</dd>
          </div>
          <div v-if="run.actor">
            <dt>Actor</dt>
            <dd>{{ run.actor }}</dd>
          </div>
          <div>
            <dt>Attempt</dt>
            <dd>{{ detail.runAttempt }}</dd>
          </div>
          <div>
            <dt>Started</dt>
            <dd :title="new Date(run.startedAt).toLocaleString()">
              {{ relativeTime(run.startedAt) }}
            </dd>
          </div>
          <div>
            <dt>Duration</dt>
            <dd>{{ formatDuration(displayDuration) }}</dd>
          </div>
        </dl>
        <div class="run-actions">
          <button
            v-if="canRerunAll"
            type="button"
            class="btn-small"
            :disabled="actionBusy !== null"
            @click="rerunAll"
          >
            {{ actionBusy === "rerun-all" ? "Starting..." : "Re-run all jobs" }}
          </button>
          <button
            v-if="canRerunFailed"
            type="button"
            class="btn-small"
            :disabled="actionBusy !== null"
            @click="rerunFailed"
          >
            {{
              actionBusy === "rerun-failed"
                ? "Starting..."
                : "Re-run failed jobs"
            }}
          </button>
          <button
            v-if="isActive"
            type="button"
            class="btn-small btn-danger"
            :disabled="actionBusy !== null"
            @click="cancelRun"
          >
            {{ actionBusy === "cancel" ? "Cancelling..." : "Cancel run" }}
          </button>
          <button type="button" class="btn-small" @click="load">Refresh</button>
          <a
            class="run-external"
            :href="run.htmlUrl"
            target="_blank"
            rel="noopener"
            >Open on GitHub &#x2197;</a
          >
        </div>
        <div
          v-if="actionMessage"
          class="dispatch-result dispatch-success"
          role="status"
        >
          {{ actionMessage }}
        </div>
        <div
          v-if="actionError"
          class="dispatch-result dispatch-error"
          role="alert"
        >
          {{ actionError }}
        </div>
      </section>

      <section class="jobs-section">
        <div class="section-title-row">
          <h3>Jobs</h3>
          <span class="hint"
            >{{ detail.jobs.length }} job{{
              detail.jobs.length === 1 ? "" : "s"
            }}
            &middot; {{ formatStatusLabel(displayStatus(run)) }}</span
          >
        </div>
        <JobCard
          v-for="job in sortedJobs"
          :key="job.id"
          :job="job"
          :owner="owner"
          :repo="repo"
          @rerun="rerunJobById"
        />
        <div v-if="sortedJobs.length === 0" class="empty-card">
          This run has no jobs yet. Jobs appear here once GitHub starts them.
        </div>
      </section>
    </template>
  </div>
</template>
