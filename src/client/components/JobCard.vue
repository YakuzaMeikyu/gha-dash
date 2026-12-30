<script setup lang="ts">
import { computed, ref } from "vue";
import type { JobLog, WorkflowJob, WorkflowJobStep } from "../../types.js";
import { formatDuration, formatStatusLabel } from "../../types.js";
import { useNow } from "../composables/useNow.js";
import StatusIcon from "./StatusIcon.vue";

const props = defineProps<{
  job: WorkflowJob;
  owner: string;
  repo: string;
}>();

const emit = defineEmits<{ rerun: [jobId: number] }>();

const now = useNow();
const showLog = ref(false);
const log = ref<JobLog | null>(null);
const logLoading = ref(false);
const logError = ref<string | null>(null);

function liveDuration(
  status: string,
  startedAt: string | null,
  completedAt: string | null,
  duration: number | null,
): string {
  if (startedAt && completedAt && duration !== null) {
    return formatDuration(duration);
  }
  if (status !== "completed" && startedAt) {
    return formatDuration(
      Math.max(0, now.value - new Date(startedAt).getTime()),
    );
  }
  return "";
}

const jobDuration = computed(() =>
  liveDuration(
    props.job.status,
    props.job.startedAt,
    props.job.completedAt,
    props.job.duration,
  ),
);

function stepDuration(step: WorkflowJobStep): string {
  return liveDuration(
    step.status,
    step.startedAt,
    step.completedAt,
    step.duration,
  );
}

const statusLabel = computed(() =>
  formatStatusLabel(
    props.job.status === "completed" && props.job.conclusion
      ? props.job.conclusion
      : props.job.status,
  ),
);

const logAvailable = computed(
  () =>
    !["queued", "waiting", "pending", "requested"].includes(props.job.status),
);

const canRerun = computed(
  () => props.job.status === "completed" && props.job.conclusion !== "skipped",
);

async function loadLog() {
  if (logLoading.value) return;
  logLoading.value = true;
  logError.value = null;
  try {
    const res = await fetch(
      `/api/jobs/${encodeURIComponent(props.owner)}/${encodeURIComponent(props.repo)}/${props.job.id}/log`,
    );
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(
        (body as { error?: string } | null)?.error ??
          `Failed to load log (${res.status})`,
      );
    }
    log.value = body as JobLog;
  } catch (err) {
    logError.value = (err as Error).message;
  } finally {
    logLoading.value = false;
  }
}

function toggleLog() {
  showLog.value = !showLog.value;
  if (showLog.value && !log.value) void loadLog();
}
</script>

<template>
  <section class="job-card" :data-job-id="job.id">
    <header class="job-header">
      <div class="job-heading">
        <StatusIcon :status="job.status" :conclusion="job.conclusion" />
        <h4>{{ job.name }}</h4>
        <span v-if="job.runnerName" class="job-runner"
          >on <code>{{ job.runnerName }}</code></span
        >
        <span v-if="job.labels.length" class="job-labels">
          <code v-for="label in job.labels" :key="label">{{ label }}</code>
        </span>
      </div>
      <div class="job-meta">
        <span class="job-status-text">{{ statusLabel }}</span>
        <span v-if="jobDuration" class="job-duration">{{ jobDuration }}</span>
        <button
          v-if="logAvailable"
          type="button"
          class="btn-small"
          @click="toggleLog"
        >
          {{ showLog ? "Hide log" : "View log" }}
        </button>
        <button
          v-if="canRerun"
          type="button"
          class="btn-small"
          @click="emit('rerun', job.id)"
        >
          Re-run job
        </button>
        <a
          v-if="job.htmlUrl"
          class="job-external"
          :href="job.htmlUrl"
          target="_blank"
          rel="noopener"
          title="Open job on GitHub"
          >&#x2197;</a
        >
      </div>
    </header>

    <ol v-if="job.steps.length" class="job-steps">
      <li v-for="step in job.steps" :key="step.number" class="job-step">
        <StatusIcon :status="step.status" :conclusion="step.conclusion" />
        <span class="step-name">{{ step.name }}</span>
        <span class="step-duration">{{ stepDuration(step) }}</span>
      </li>
    </ol>
    <p v-else class="hint job-no-steps">No steps recorded.</p>

    <div v-if="showLog" class="job-log-section">
      <div v-if="logLoading" class="hint">Loading log...</div>
      <div v-else-if="logError" class="log-error">
        <div class="dispatch-result dispatch-error">{{ logError }}</div>
        <button type="button" class="btn-small" @click="loadLog">Retry</button>
      </div>
      <template v-else-if="log">
        <div v-if="log.truncated" class="hint">
          Log truncated to fit the panel ({{ log.bytes }} bytes total).
        </div>
        <pre class="job-log">{{ log.log }}</pre>
      </template>
    </div>
  </section>
</template>
