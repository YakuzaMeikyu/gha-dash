<script setup lang="ts">
import { computed } from "vue";
import type { WorkflowRun } from "../../types.js";
import { displayStatus, formatStatusLabel } from "../../types.js";

const props = defineProps<{ run: WorkflowRun }>();

const status = computed(() => displayStatus(props.run));
const label = computed(() => formatStatusLabel(status.value));
</script>

<template>
  <span
    class="status-badge"
    :class="`status-${status}`"
    :aria-label="`Status: ${label}`"
    >{{ label }}</span
  >
</template>
