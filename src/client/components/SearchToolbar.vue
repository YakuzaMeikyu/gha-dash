<script setup lang="ts">
defineProps<{
  searchQuery: string;
  failuresOnly: boolean;
}>();

const emit = defineEmits<{
  "update:searchQuery": [value: string];
  "update:failuresOnly": [value: boolean];
  expandAll: [];
  collapseAll: [];
}>();
</script>

<template>
  <div class="toolbar">
    <div class="search-field">
      <svg
        class="search-icon"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="6.5"
          cy="6.5"
          r="4.5"
          stroke="currentColor"
          stroke-width="1.6"
        />
        <path
          d="m10 10 3.5 3.5"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
        />
      </svg>
      <input
        type="text"
        placeholder="Search workflows..."
        aria-label="Search workflows"
        :value="searchQuery"
        @input="
          emit('update:searchQuery', ($event.target as HTMLInputElement).value)
        "
      />
      <button
        v-if="searchQuery"
        type="button"
        class="search-clear"
        aria-label="Clear search"
        @click="emit('update:searchQuery', '')"
      >
        &times;
      </button>
    </div>
    <label class="filter-toggle" :class="{ active: failuresOnly }">
      <input
        type="checkbox"
        :checked="failuresOnly"
        @change="
          emit(
            'update:failuresOnly',
            ($event.target as HTMLInputElement).checked,
          )
        "
      />
      Failures only
    </label>
    <div class="checkbox-helpers">
      <button type="button" @click="emit('expandAll')">Expand</button>
      <button type="button" @click="emit('collapseAll')">Collapse</button>
    </div>
  </div>
</template>
