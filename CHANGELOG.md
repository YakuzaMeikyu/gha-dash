# Changelog

## [Unreleased]

### Features

- **Runner pool autoscaling** — Runners page policies watch queued/running jobs per pool, compute a target within min/max, run a configurable scale command with `GHA_DASH_*` environment variables, enforce idle timeouts, cooldowns and offline pruning, and expose status through `/api/autoscaling`; see `docs/AUTOSCALING.md`.
- **Bundled Docker socket scale script** — `dist/scale-pool.js` starts/stops runner containers through the Docker Engine API (Unix socket, Windows named pipe or `DOCKER_HOST`) and registry/runner APIs; `scripts/scale-pool.config.example.json` plus `docker-compose.autoscale.yml` provide the runner image, env mapping, binds and socket mount for a self-hosted pool.
- **Runner cache and Docker-job configuration** — `scale-pool` config and environment accept `runnerWorkdir`, `hostNetwork` and `gitMirror`: the script derives the shared workdir bind mount and `RUNNER_WORKDIR`, host networking, the `docker-jobs` label and `GIT_CONFIG_*` insteadOf entries for a git mirror, while `docker-compose.runner-cache.yml` and `GHA_DASH_MIRROR_REPOS` provide the optional mirror service; see `docs/AUTOSCALING.md`.
- **Run detail view** — open any run to see its jobs, steps, runner, live durations and on-demand job logs, with Re-run all jobs, Re-run failed jobs, Re-run job and Cancel run actions.
- **Runner pools page** — self-hosted runners grouped by custom label with idle/busy/offline capacity, plus queued and running runs from the watched repositories.
- **Local deployment options** — `GH_TOKEN`/`GITHUB_TOKEN`, `GHA_DASH_REPOS`, `GHA_DASH_CONFIG_DIR`, `GHA_DASH_PORT` and `GHA_DASH_REFRESH_INTERVAL` configure the panel without editing files; see `docs/LOCAL-CI.md`.
- **Docker deployment** — multi-stage `Dockerfile`, `docker-compose.yml`, `.dockerignore` and `.env.example` run the panel on Windows Docker Desktop and Linux/macOS; `GHA_DASH_HOST` controls the bind address (the container binds `0.0.0.0` behind a `127.0.0.1` host port) and settings plus cache persist in the `gha-dash-data` volume.

### Maintenance

- **Proxy-less runner deployment** — `docs/AUTOSCALING.md` documents a no-proxy recipe (AliDNS DoH resolution with TCP/443 probes and a 45-second hosts watchdog, Git over SSH on port 443, npm/setup-node/Cargo/Docker caches, panel `api.github.com` pinning and the measured limits); `scripts/runner-no-proxy-entrypoint.sh` and `scripts/runner-no-proxy.Dockerfile.example` provide the runner entrypoint and derived image, with unit tests for hosts rewriting, fallback addresses and SSH config setup.
- **project-framework-kit integration** — `@yakuzaryo/project-framework-kit` is installed via npm; `npm run lint` runs `pfk lint` (no-comment lint) plus ESLint, and `npm run verify` / `npm run state-machine` provide verification manifests and evidence rendering with `.agents/skills/` and `verify.config.json`.
- **Node.js 26 baseline** — supported runtime (`engines.node`), CI matrix, release/publish toolchain (Node 26.15.1 / npm 11.21.3), server build target and docs now use Node 26, with `.nvmrc` pinning the major version.
- **CI matrix without macOS** — `build.yml` tests Node 26 on Ubuntu and Windows only, so PR checks no longer depend on macOS runners.

### Fixes

- **Per-machine runner capacity** — autoscaling now scopes runner counts, `min` and `max` to the panel's own machine instance: each installation persists a generated `instanceId` (or `GHA_DASH_INSTANCE_ID`), runners are labelled `gha-dash-instance-<instanceId>`, and scale commands receive `GHA_DASH_INSTANCE_ID`/`GHA_DASH_INSTANCE_LABEL`. The bundled scale script labels new runners and adopts existing local containers by adding the label, and it no longer counts, scales down or prunes runners registered by another machine.
- **Queued vs running** — active runs now take their status from their latest jobs instead of GitHub's lagging run and check-suite aggregates: a run is **Running** (formerly "In progress") only while a job is in progress, and **Queued** while every unfinished job waits for a runner, consistently in the Actions list, run detail and Runner pools page.
- **Actions-only panel** — refresh no longer calls Pull requests or Issues endpoints and repository headers drop the PR/issue counters, so a fine-grained token limited to Actions, runners and repository metadata loads the panel instead of failing; full refreshes now cost one counted request per repository.
- **Hardened local actions and refreshes** — action routes require JSON, reject cross-origin requests and only act on watched repositories; legacy disk caches are normalised; runner refresh respects the rate-limit floor and latches admin-permission failures; job logs stream with bounded memory; run detail keeps polling after an action.

## [1.0.2] - 2026-11-04

### Maintenance

- GitHub releases now wait for the npm package to be approved, and carry these release notes.

## [1.0.1] - 2026-08-08

### Features

- **Refresh repository list** — Settings can rediscover accessible repositories without changing selected repos.

### Fixes

- **Accurate workflow status** — The dashboard now reconciles GitHub's run and check-suite state instead of replaying stale cached responses.
- **Complete state handling** — Obsolete rows are cleared, `requested` runs keep polling, and all GitHub conclusions render correctly.

### Maintenance

- Updated dependencies and pinned CI actions; added a standard `make preflight` release check.

## [0.8.2] - 2026-04-27

### Fixes

- **Refresh reliability** — Workflow run refreshes now avoid stale GitHub Actions ETags, while rate-limit budgeting accounts for the extra uncached API work.
- **Quieter polling** — Removed temporary Octokit request logging so normal dashboard refreshes no longer print every GitHub API call.

## [0.8.0] - 2026-04-15

### Features

- **Live-updating duration** — the Duration column now ticks every second for in-progress runs, so you can see elapsed time grow without waiting for the next poll. Completed runs still use the stable server-computed value
- **Animated in-progress status** — `in_progress` runs render as a rotating spinner (matching GitHub's style) in both status badges and collapsed status dots, so activity is visible at a glance
- **Repo link pill in header** — each repo group header now shows a pill linking to the repo on GitHub, alongside the existing PR and issues pills. Renders immediately, before stats load

### Fixes

- **Stale dashboard when runs transition** — GitHub's runs endpoint was observed returning 304 while a run's status actually changed (e.g. queued → in_progress), leaving the dashboard frozen on old state. Full refresh now bypasses ETag caching for the runs endpoint, and refresh budgeting accounts for the additional counted request alongside PR counts
- **Crash on first run before bundle extracts** — hitting the server while `npx gha-dash` was still extracting the Vue bundle produced an unhandled `NotFoundError`. Missing SPA files now return a quiet 503 so the error is recoverable

## [0.7.0] - 2026-04-12

### Features

- **ETag conditional requests** — cache GitHub API ETags so unchanged responses return 304 Not Modified, which GitHub doesn't count against your rate limit. Steady-state full refreshes now consume near-zero quota (100% hit rate observed in production with 17 repos)
- **Lightweight active polling** — when workflows are in progress, the 15-second active poll now calls only the workflow runs endpoint (1 API call per repo) instead of the full 4-call suite (repo metadata, workflow list, PR stats, and runs). Cached workflow IDs from the most recent full refresh are used to filter deleted workflows
- **ETag health in refresh log** — the post-refresh log line now reports `ETag cache: N hits / M misses (K entries)` so operators can monitor cache effectiveness. A `(N without etag!)` suffix appears if any responses arrive without ETag headers, surfacing silent degradation from upstream proxies

### Fixes

- **Stale PR counts from cached Link headers** — `pulls.list` ETag only hashes the visible response body, not the full list state, so closing PRs not on the first page wouldn't invalidate the cache. PR count requests now bypass ETag caching entirely
- **`/rate_limit` false alarm** — GitHub sends `Cache-Control: no-cache` and no ETag on `/rate_limit`, which inflated the "without etag" counter. Rate limit requests now skip the cache since the endpoint is exempt from quota anyway

## [0.6.0] - 2026-04-07

### Features

- **Adaptive refresh scheduling** — when workflows are actively running, gha-dash predicts completion times from rolling median duration history and refreshes only those repos at the right moment, instead of refreshing everything on a fixed interval
- **Server-sent events (SSE)** — the client receives real-time push updates via `/api/events` instead of polling, so workflow status changes appear immediately
- **All active runs shown** — each workflow now shows all in-progress runs, not just the latest one
- **Status dots always visible** — color-coded workflow status dots now show in repo headers whether collapsed or expanded

## [0.5.0] - 2026-04-07

### Features

- **PR and issue counts** in repo headers — linked pills show open PRs (fork icon) and open issues (circle icon), linking to GitHub
- **Dispatch permission gating** — clicking dispatch on a repo where your `gh` token lacks write access shows a clear error with instructions to fix (`gh auth refresh -s workflow`)
- **Repo header layout** — flex-aligned header contents for consistent vertical alignment

## [0.4.0] - 2026-04-03

### Features

- `--help` and `--version` CLI flags

### Fixes

- Single CSS source of truth — fixes missing footer and status dot styles in production builds
- Dev port documentation — README now explains the dual-port dev setup (Express :3131 + Vite :5173)

## [0.3.0] - 2026-04-03

### Fixes

- Add `repository` field to package.json for npm OIDC provenance

## [0.2.0] - 2026-04-03

### Features

- **Collapsed status dots** — color-coded dots per workflow when a repo group is collapsed, with tooltip showing workflow name and status
- **Footer attribution** — links to GitHub repo and PhotoStructure

### Fixes

- **Deleted workflows filtered out** — uses GitHub's workflow list API to exclude runs for removed workflow files
- **Missing workflows fixed** — removed branch filter that hid workflows only triggered by pull requests
- **Config save awaits refresh** — adding a repo in settings now shows its workflows immediately instead of after the next poll
- Dev startup race condition — Vue app retries API fetch if Express hasn't started yet

## [0.1.1] - 2026-04-03

### Features

- **Vue 3 SPA** replaces EJS + HTMX frontend — reactive state survives data refreshes (collapse, sort, filter state no longer destroyed)
- Sortable, searchable workflow table grouped by repo
- Collapsible repo groups with localStorage persistence
- Workflow dispatch with typed input forms
- Settings page for repo selection and rate limit tuning
- Rate limit aware: budget caps, rotation, reserve floor
- Dark mode (automatic via OS preference)
- Disk cache — restarts don't refetch
- Initial npm release — `npx gha-dash`

[1.0.2]: https://github.com/photostructure/gha-dash/releases/tag/v1.0.2
[1.0.1]: https://github.com/photostructure/gha-dash/releases/tag/v1.0.1
[0.8.2]: https://github.com/photostructure/gha-dash/releases/tag/v0.8.2
[0.8.0]: https://github.com/photostructure/gha-dash/releases/tag/v0.8.0
[0.7.0]: https://github.com/photostructure/gha-dash/releases/tag/v0.7.0
[0.6.0]: https://github.com/photostructure/gha-dash/releases/tag/v0.6.0
[0.5.0]: https://github.com/photostructure/gha-dash/releases/tag/v0.5.0
[0.4.0]: https://github.com/photostructure/gha-dash/releases/tag/v0.4.0
[0.3.0]: https://github.com/photostructure/gha-dash/releases/tag/v0.3.0
[0.2.0]: https://github.com/photostructure/gha-dash/releases/tag/v0.2.0
[0.1.1]: https://github.com/photostructure/gha-dash/releases/tag/v0.1.1
