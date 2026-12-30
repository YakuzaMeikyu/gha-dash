<script setup lang="ts">
import { computed } from "vue";
import { formatStatusLabel } from "../../types.js";

const props = defineProps<{
  status: string;
  conclusion?: string | null;
}>();

const display = computed(() =>
  props.status === "completed" && props.conclusion
    ? props.conclusion
    : props.status,
);

const label = computed(() => formatStatusLabel(display.value));

const glyph = computed(() => {
  switch (display.value) {
    case "success":
      return "\u2713";
    case "failure":
    case "startup_failure":
    case "timed_out":
      return "\u2717";
    case "cancelled":
    case "skipped":
    case "stale":
      return "\u2298";
    case "neutral":
      return "\u2022";
    default:
      return "";
  }
});
</script>

<template>
  <span
    class="status-icon"
    :class="`icon-${display}`"
    :title="label"
    :aria-label="`Status: ${label}`"
  >
    <span v-if="glyph" aria-hidden="true">{{ glyph }}</span>
  </span>
</template>
