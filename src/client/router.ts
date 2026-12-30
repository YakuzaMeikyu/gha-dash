import { createRouter, createWebHistory } from "vue-router";
import DashboardView from "./views/DashboardView.vue";
import RunDetailView from "./views/RunDetailView.vue";
import RunnersView from "./views/RunnersView.vue";
import SettingsView from "./views/SettingsView.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", component: DashboardView },
    { path: "/runners", component: RunnersView },
    { path: "/runs/:owner/:repo/:runId", component: RunDetailView },
    { path: "/settings", component: SettingsView },
  ],
});
