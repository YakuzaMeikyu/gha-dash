<script setup lang="ts">
import { useRoute } from "vue-router";
import type { RateLimitInfo } from "../composables/useWorkflows";
import RateLimitBadge from "./RateLimitBadge.vue";
import RefreshIcon from "./RefreshIcon.vue";

defineProps<{
  rateLimit?: RateLimitInfo | null;
  refreshing?: boolean;
}>();

const emit = defineEmits<{ refreshAll: [] }>();
const route = useRoute();
</script>

<template>
  <header>
    <h1>
      <router-link class="product-title" to="/">
        <img src="/logo.svg" alt="" aria-hidden="true" />
        gha-dash
      </router-link>
    </h1>
    <nav>
      <router-link
        to="/"
        class="nav-link"
        :class="{ 'nav-active': route.path === '/' }"
        >Actions</router-link
      >
      <router-link
        to="/runners"
        class="nav-link"
        :class="{ 'nav-active': route.path.startsWith('/runners') }"
        >Runners</router-link
      >
      <router-link
        to="/settings"
        class="nav-link"
        :class="{ 'nav-active': route.path === '/settings' }"
        >Settings</router-link
      >
      <template v-if="route.path !== '/settings'">
        <span class="nav-sep" aria-hidden="true"></span>
        <RateLimitBadge :rate-limit="rateLimit ?? null" />
        <button
          type="button"
          class="btn-refresh-all"
          :class="{ spinning: refreshing }"
          title="Refresh all repos"
          @click="emit('refreshAll')"
        >
          <RefreshIcon />
          Refresh
        </button>
      </template>
    </nav>
  </header>
</template>
