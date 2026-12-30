<script setup lang="ts">
import { provide } from "vue";
import AppHeader from "./components/AppHeader.vue";
import { useWorkflows } from "./composables/useWorkflows";

const workflows = useWorkflows();

// Provide to child components so DashboardView doesn't need its own instance
provide("workflows", workflows);
</script>

<template>
  <AppHeader
    :rate-limit="workflows.rateLimit.value"
    :refreshing="workflows.refreshing.value"
    @refresh-all="workflows.refreshAll"
  />
  <main>
    <router-view />
  </main>
  <footer class="app-footer">
    Local CI panel built on
    <a
      href="https://github.com/photostructure/gha-dash"
      target="_blank"
      rel="noopener"
      >gha-dash</a
    >
    (Apache-2.0) by
    <a href="https://photostructure.com" target="_blank" rel="noopener"
      >PhotoStructure, Inc.</a
    >
  </footer>
</template>
