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
- **Autoscaling** — per-pool policies watch queued jobs, compute a target
  runner count between min and max, and run a configurable scale command; the
  built-in `dist/scale-pool.js` starts and stops runner containers through the
  Docker socket (or bring your own command), and each machine counts only its
  own runners; see [docs/AUTOSCALING.md](docs/AUTOSCALING.md)
- Trigger `workflow_dispatch` workflows with typed input forms
- Dark mode (automatic via OS preference)
- Works immediately — discovers your repos on first run, no config needed
- Actions-only access — the panel never calls Pull requests or Issues APIs, so
  a fine-grained token only needs Actions and runner access plus repository
  metadata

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
environment variables and the HTTP API the UI uses. Pull requests and Issues
repository permissions are not required.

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
| `autoscale`       | disabled         | Per-pool autoscaling policies and scale commands.          |
| `instanceId`      | generated        | This machine's autoscaling runner identity.                |

Use the Settings page to add/remove repos and configure options interactively.
Configure autoscaling policies on the Runners page; see
[docs/AUTOSCALING.md](docs/AUTOSCALING.md) for the policy model, scale-command
environment variables and examples.

Environment variables (useful for local deployments and containers):

| Variable                    | Description                                                     |
| --------------------------- | --------------------------------------------------------------- |
| `GH_TOKEN` / `GITHUB_TOKEN` | Token to use instead of `gh auth token`                         |
| `GHA_DASH_REPOS`            | Comma-separated `owner/repo` list to watch, overriding config   |
| `GHA_DASH_CONFIG_DIR`       | Directory for `config.json` and `cache.json`                    |
| `GHA_DASH_HOST`             | Bind address (default `127.0.0.1`; Docker image uses `0.0.0.0`) |
| `GHA_DASH_PORT`             | Server port unless `--port` is passed                           |
| `GHA_DASH_REFRESH_INTERVAL` | Seconds between full refreshes, overriding config               |
| `GHA_DASH_INSTANCE_ID`      | Pin this machine's autoscaling runner instance id               |
| `GITHUB_API_URL`            | REST base URL (default `https://api.github.com`, e.g. GHES)     |

Example:

```bash
GH_TOKEN="$GITHUB_TOKEN" \
GHA_DASH_REPOS="owner/repo" \
GHA_DASH_CONFIG_DIR="$PWD/.config" \
GHA_DASH_PORT=3131 \
node dist/cli.js --no-open
```

## Docker

`gha-dash` ships a multi-stage `Dockerfile` and a `docker-compose.yml` for a
single-container deployment. It works with Docker Desktop on Windows (Linux
container mode) and with Docker Engine on macOS/Linux.

### Quick start

1. Copy `.env.example` to `.env` and set `GH_TOKEN` to a token with the
   permissions in [docs/LOCAL-CI.md](docs/LOCAL-CI.md#token-permissions).
   Optionally set `GHA_DASH_REPOS` and `GHA_DASH_PORT`.
2. Build and start:

   Windows PowerShell:

   ```powershell
   Copy-Item .env.example .env
   notepad .env
   docker compose up -d --build
   ```

   macOS/Linux:

   ```bash
   cp .env.example .env
   $EDITOR .env
   docker compose up -d --build
   ```

3. Open `http://localhost:3131` (or the port set in `GHA_DASH_PORT`).

### How it runs

- `GH_TOKEN` comes from the host `.env`; the token is never baked into the image
  or exposed to the browser. Inside the container there is no `gh` CLI, so the
  token is required.
- Compose publishes the port on `127.0.0.1` only. The container itself binds
  `0.0.0.0` (`GHA_DASH_HOST`) so the port mapping works.
- Settings (`config.json`) and the cache (`cache.json`) live in the named volume
  `gha-dash-data` mounted at `/data` (`GHA_DASH_CONFIG_DIR`), so they survive
  rebuilds and need no Windows path mapping.
- The image healthcheck polls `/`; `docker compose ps` reports the container as
  healthy once the UI is served. Compose refuses to start until `GH_TOKEN` is
  set in `.env`.

### Autoscaling with Docker

The image includes `dist/scale-pool.js`, which starts and stops runner
containers through the Docker socket. Containerized runners that run jobs
calling `docker run` or reaching `127.0.0.1` ports need a host-visible work
directory and host networking; see
[Containerized runners and Docker jobs](docs/AUTOSCALING.md#containerized-runners-and-docker-jobs)
and
[scale-pool.config.containerized-runner.example.json](scripts/scale-pool.config.containerized-runner.example.json).
The same example uses the `runnerWorkdir`, `hostNetwork` and `gitMirror`
options; the optional git-mirror service that fills the mirror volume is in
[docker-compose.runner-cache.yml](docker-compose.runner-cache.yml).
Copy the example config, fill in the runner image/environment for your pool,
then start with the autoscaling override so the socket and config are mounted
into the panel container:

```bash
cp scripts/scale-pool.config.example.json scale-pool.config.json
docker compose -f docker-compose.yml -f docker-compose.autoscale.yml up -d --build
```

Set the pool's `scaleCommand` to
`node /app/dist/scale-pool.js --config /data/scale-pool.json` in the Runners
page. Set `DOCKER_GID` to the socket's group ID when the non-root container
user cannot access `/var/run/docker.sock`. Run the script without Docker with
`node dist/scale-pool.js --config scale-pool.config.json`; on native Windows it
defaults to `\\.\pipe\docker_engine`. See
[docs/AUTOSCALING.md](docs/AUTOSCALING.md#bundled-docker-socket-scale-script)
for the configuration reference.

Jobs that call `docker build` or `docker pull` through the mounted socket use the
host Docker daemon, whose proxy is separate from `runnerEnv`; see
[Host Docker proxy and base image cache](docs/AUTOSCALING.md#host-docker-proxy-and-base-image-cache)
for daemon proxy setup, base image pre-pull and the Docker Desktop
`extra_hosts` caveat.

When the runner host has no usable proxy, the deployment can resolve GitHub
through DoH, pin reachable addresses with a hosts watchdog, route Git over SSH
on port 443 and mirror dependency registries inside the runner; see
[Proxy-less environments](docs/AUTOSCALING.md#proxy-less-environments) and the
example [`scripts/runner-no-proxy-entrypoint.sh`](scripts/runner-no-proxy-entrypoint.sh)
with [`scripts/runner-no-proxy.Dockerfile.example`](scripts/runner-no-proxy.Dockerfile.example).
The same section covers pinning `api.github.com` for the panel, seeding
`setup-node`/Cargo/Docker caches and the measured limits.

### Without Compose

```bash
docker build -t gha-dash .
docker run -d --name gha-dash --restart unless-stopped -p 127.0.0.1:3131:3131 -e GH_TOKEN=YOUR_TOKEN -e GHA_DASH_REPOS=owner/repo -v gha-dash-data:/data gha-dash
```

The same single-line command works in PowerShell and in bash/zsh after
replacing `YOUR_TOKEN`. Prefer the named volume over a Windows bind mount so the
container user owns `/data`.

### Updating, logs and removal

```bash
docker compose up -d --build
docker compose logs -f
docker compose down
```

`docker compose down` keeps the `gha-dash-data` volume; `docker compose down -v`
also removes the saved settings and cache.

### Docker environment variables

Set values in `.env` (Compose reads it automatically) or export them before
running `docker compose`:

| Variable                    | Container default | Effect                                                       |
| --------------------------- | ----------------- | ------------------------------------------------------------ |
| `GH_TOKEN`                  | required          | GitHub token used for all API calls                          |
| `GHA_DASH_REPOS`            | unset             | Comma-separated `owner/repo` list to watch                   |
| `GHA_DASH_PORT`             | `3131`            | Host port published on `127.0.0.1` (container stays on 3131) |
| `GHA_DASH_REFRESH_INTERVAL` | unset             | Seconds between refreshes, overriding the settings page      |
| `GITHUB_API_URL`            | unset             | REST base URL for GitHub Enterprise Server                   |
| `GHA_DASH_HOST`             | `0.0.0.0`         | Bind address inside the container                            |
| `GHA_DASH_CONFIG_DIR`       | `/data`           | Directory for `config.json` and `cache.json`                 |
| `GHA_DASH_SCALE_CONFIG`     | unset             | Scale script config path (autoscaling override sets it)      |
| `GHA_DASH_INSTANCE_ID`      | unset             | Pin this machine's autoscaling runner instance id            |
| `DOCKER_GID`                | unset             | Supplementary group ID for Docker socket access              |

`NODE_IMAGE` (build argument, default `node:26-alpine`) overrides the base image
for the build and runtime stages, for example when using a registry mirror.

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

The repository uses [project-framework-kit](https://github.com/YakuzaMeikyu/project-framework-kit)
(`pfk`) through the npm package `@yakuzaryo/project-framework-kit` for
verification, no-comment lint and state-machine evidence:

```bash
npm run lint                  # pfk lint + eslint
npm run verify -- doctor      # environment, config and no-comment lint
npm run verify -- run --feature autoscaling-pfk
npm run state-machine -- validate state-machine-evidence/acceptance/<id>/acceptance.yaml
```

Agent and contributor rules live in [AGENTS.md](AGENTS.md); development skills
are in `.agents/skills/`.

## Acknowledgments

Based on [gha-dash](https://github.com/photostructure/gha-dash) by
[PhotoStructure, Inc.](https://photostructure.com), which was inspired by
[github-action-dashboard](https://github.com/chriskinsman/github-action-dashboard)
by Chris Kinsman.

## License

[Apache-2.0](LICENSE)
