<p align="center">
  <img src="src/client/public/logo.svg" alt="gha-dash" width="256">
</p>

# gha-dash

A local, GitHub Actions-style CI panel for your repositories and self-hosted
runner pools. See workflow runs at a glance, open a run to inspect jobs, steps
and job logs, and watch runner pools and queued work in the same place.

This repository is a standalone, open-source fork of
[photostructure/gha-dash](https://github.com/photostructure/gha-dash) (Apache-2.0)
extended with run details, job logs, runner pools and local deployment options.

**Prerequisites:** Node.js 26 or later, and either an authenticated
[`gh` CLI](https://cli.github.com/) or a `GH_TOKEN` / `GITHUB_TOKEN` with the
permissions listed below.

```bash
npm ci --ignore-scripts
npm run build
node dist/cli.js --no-open
```

Opens `http://localhost:3131` in your browser. All settings are configurable in
the UI or through environment variables.

| Flag               | Description                          |
| ------------------ | ------------------------------------ |
| `--port N`, `-p N` | Use a different port (default: 3131) |
| `--no-open`        | Don't auto-open browser              |

## What it does

- Shows workflow runs in a sortable, searchable table grouped by repo
- Auto-refreshes via background polling
- Collapsible repo groups with color-coded status dots
- Filter to failures only with one click
- **Run detail** — click a run to see its jobs, steps, runner, live durations
  and each job's log loaded on demand, with Re-run all jobs, Re-run failed jobs,
  Re-run job and Cancel run actions
- **Runner pools** — self-hosted runners grouped by their custom pool labels
  (for example `ci-checks`) with idle/busy/offline capacity, plus the
  queued and currently running runs from the watched repositories
- Trigger `workflow_dispatch` workflows with typed input forms
- Dark mode (automatic via OS preference)
- Works immediately — discovers your repos on first run, no config needed

## Screenshots

![Actions dashboard](docs/screenshots/actions.png)

![Run detail](docs/screenshots/run-detail.png)

![Runner pools](docs/screenshots/runners.png)

These screenshots use synthetic demo data served by a local fixture GitHub API.

## Local CI panel

Pair the panel with an elastic self-hosted runner pool: the pool controller
registers ephemeral or warm runner containers against the repository (by label),
and this panel shows what is queued, what is running, which pool has capacity,
and how each job and step progressed.

See [docs/LOCAL-CI.md](docs/LOCAL-CI.md) for the data flow, token permissions,
environment variables and the HTTP API the UI uses.

## Configuration

Config lives at `~/.config/gha-dash/config.json` (Linux/macOS) or
`%APPDATA%/gha-dash/config.json` (Windows). Set `GHA_DASH_CONFIG_DIR` to use a
different directory.

| Field             | Default          | Description                                                |
| ----------------- | ---------------- | ---------------------------------------------------------- |
| `repos`           | `[]`             | Repos to monitor. Empty = discover all your repos.         |
| `refreshInterval` | `3600`           | Seconds between API refreshes.                             |
| `rateLimitFloor`  | `500`            | Stop refreshing when API calls remaining drops below this. |
| `rateBudgetPct`   | `50`             | Max percentage of rate limit to use per refresh cycle.     |
| `hiddenWorkflows` | `["dependabot"]` | Hide workflows whose name contains any of these.           |
| `port`            | `3131`           | Server port.                                               |

Use the Settings page to add/remove repos and configure options interactively.

Environment variables (useful for local deployments and containers):

| Variable                    | Description                                                   |
| --------------------------- | ------------------------------------------------------------- |
| `GH_TOKEN` / `GITHUB_TOKEN` | Token to use instead of `gh auth token`                       |
| `GHA_DASH_REPOS`            | Comma-separated `owner/repo` list to watch, overriding config |
| `GHA_DASH_CONFIG_DIR`       | Directory for `config.json` and `cache.json`                  |
| `GHA_DASH_PORT`             | Server port unless `--port` is passed                         |
| `GHA_DASH_REFRESH_INTERVAL` | Seconds between full refreshes, overriding config             |
| `GITHUB_API_URL`            | REST base URL (default `https://api.github.com`, e.g. GHES)   |

Example:

```bash
GH_TOKEN="$GITHUB_TOKEN" \
GHA_DASH_REPOS="owner/repo" \
GHA_DASH_CONFIG_DIR="$PWD/.config" \
GHA_DASH_PORT=3131 \
node dist/cli.js --no-open
```

## Rate limiting

gha-dash caches aggressively to stay within GitHub's 5,000 requests/hour limit:

- Default branch names are cached permanently (fetched once per repo)
- Workflow data is cached to disk — restarts don't refetch
- Refreshes skip entirely when remaining calls are below the floor
- When budget is tight, repos are refreshed in rotating batches
- Runner listings are cached for 15 seconds; job logs are fetched only when you
  open them (truncated at 1 MiB)

## Development

```bash
git clone <your-fork-url>
cd gha-dash
# Node 26 is required (see .nvmrc). Node 26 bundles npm 11.12 or later, which
# enforces the min-release-age cooldown in .npmrc.
npm run install:deps
npm run dev       # starts Express (API on :3131) + Vite (UI on :5173)
npm test          # vitest
npm run build     # production build → dist/
```

`npm run dev` opens `http://localhost:5173` automatically. The Vite dev
server proxies API requests to Express on port 3131. In production
(`node dist/cli.js`), everything is served from a single port.

## Acknowledgments

Based on [gha-dash](https://github.com/photostructure/gha-dash) by
[PhotoStructure, Inc.](https://photostructure.com), which was inspired by
[github-action-dashboard](https://github.com/chriskinsman/github-action-dashboard)
by Chris Kinsman.

## License

[Apache-2.0](LICENSE)
