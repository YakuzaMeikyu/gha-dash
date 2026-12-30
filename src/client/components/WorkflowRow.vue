<script setup lang="ts">
import { computed, ref } from "vue";
import type { WorkflowRun } from "../../types.js";
import { formatDuration, relativeTime } from "../../types.js";
import { useNow } from "../composables/useNow.js";
import DispatchForm from "./DispatchForm.vue";
import StatusBadge from "./StatusBadge.vue";

const props = defineProps<{ run: WorkflowRun; canPush: boolean }>();

const showDispatch = ref(false);

// Live-tick elapsed time for in-flight runs. Completed runs use the
// server-computed duration (stable; avoids drift if polls lag).
const now = useNow();
const displayDuration = computed(() => {
  if (props.run.status === "completed") return props.run.duration;
  return now.value - new Date(props.run.startedAt).getTime();
});

function hasLocalRun(run: WorkflowRun): boolean {
  return typeof run.runId === "number" && run.runId > 0;
}

function runDetailUrl(run: WorkflowRun): string {
  const [owner, repo] = run.repo.split("/");
  return `/runs/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${run.runId}`;
}
</script>

<template>
  <tr class="workflow-row" :data-repo="run.repo">
    <td>
      <router-link v-if="hasLocalRun(run)" :to="runDetailUrl(run)">{{
        run.workflowName
      }}</router-link>
      <a v-else :href="run.htmlUrl" target="_blank" rel="noopener">{{
        run.workflowName
      }}</a>
    </td>
    <td>
      <code>{{ run.branch }}</code>
    </td>
    <td><StatusBadge :run="run" /></td>
    <td>
      <code>{{ run.commitSha }}</code>
    </td>
    <td class="message-col">
      <router-link
        v-if="hasLocalRun(run)"
        :to="runDetailUrl(run)"
        :title="run.commitMessage"
        >{{ run.commitMessage }}</router-link
      >
      <a
        v-else
        :href="run.htmlUrl"
        target="_blank"
        rel="noopener"
        :title="run.commitMessage"
        >{{ run.commitMessage }}</a
      >
    </td>
    <td :title="new Date(run.createdAt).toLocaleString()">
      {{ relativeTime(run.createdAt) }}
    </td>
    <td>{{ formatDuration(displayDuration) }}</td>
    <td class="actions-col">
      <a
        class="row-external"
        :href="run.htmlUrl"
        target="_blank"
        rel="noopener"
        :title="`Open ${run.workflowName} run on GitHub`"
        :aria-label="`Open ${run.workflowName} run on GitHub`"
        >&#x2197;</a
      >
      <button
        type="button"
        class="btn-dispatch"
        :title="showDispatch ? 'Close dispatch' : 'Run workflow'"
        :aria-label="`Run ${run.workflowName}`"
        @click="showDispatch = !showDispatch"
      >
        &#x25B6;
      </button>
    </td>
  </tr>
  <tr v-if="showDispatch" class="dispatch-row" :data-repo="run.repo">
    <td colspan="8">
      <DispatchForm v-if="canPush" :run="run" @close="showDispatch = false" />
      <div v-else class="dispatch-form">
        <div class="dispatch-result dispatch-error">
          Your <code>gh</code> CLI token does not have write access to
          <strong>{{ run.repo }}</strong
          >. Run <code>gh auth refresh -s workflow</code> to add the workflow
          scope.
        </div>
        <button
          type="button"
          class="btn"
          @click="showDispatch = false"
          style="margin-top: 8px"
        >
          Close
        </button>
      </div>
    </td>
  </tr>
</template>
