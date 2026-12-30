# Runner pool autoscaling

`gha-dash` can watch queued GitHub Actions jobs and drive the capacity of each
self-hosted runner pool. GitHub still owns job scheduling: the panel computes
how many runners a pool should have online and runs a per-pool scale command
that starts or stops runner containers (or a runner scale set, VM, or any other
pool implementation). This is the control plane described in
[LOCAL-CI.md](LOCAL-CI.md#pairing-with-an-elastic-runner-pool).

## Policy model

Autoscaling is configured in the Runners page (**Edit policies**) or in
`config.json` under `autoscale`:

```json
{
  "enabled": true,
  "intervalSeconds": 30,
  "pools": [
    {
      "repo": "owner/repo",
      "label": "wechat-push-deploy",
      "enabled": true,
      "min": 0,
      "max": 4,
      "idleTimeoutSeconds": 300,
      "scaleCommand": "node /app/dist/scale-pool.js --config /data/scale-pool.json"
    }
  ]
}
```

| Field                | Description                                                          |
| -------------------- | -------------------------------------------------------------------- |
| `enabled`            | Master switch for the autoscaler loop.                               |
| `intervalSeconds`    | Reconcile interval, 10–3600 seconds.                                 |
| `pools[].repo`       | Watched repository (`owner/repo`).                                   |
| `pools[].label`      | Runner pool label, matched case-insensitively against job labels.    |
| `pools[].enabled`    | Per-pool switch. Disabled pools keep showing status but never scale. |
| `pools[].min`        | Minimum online runners (target floor), 0–1000.                       |
| `pools[].max`        | Maximum online runners (target ceiling), 0–1000.                     |
| `idleTimeoutSeconds` | Delay before scaling down idle capacity or pruning offline runners.  |
| `scaleCommand`       | Shell command that reconciles the pool to the requested target.      |

Each reconcile cycle:

1. Reads active workflow runs from GitHub and lists their incomplete jobs,
   grouped by the same custom pool labels used by the Runners page.
2. Reads registered runners for the watched repositories (cached for 45s).
3. Computes `target = clamp(queued + running, min, max)` for each enabled pool.
4. Compares `target` with online capacity (`idle + busy`):
   - `online < target`: runs the scale command with action `scale-up`.
   - `online > target` and enough idle capacity exists: waits
     `idleTimeoutSeconds`, then runs it with action `scale-down`.
   - `online === target` with offline runners: waits `idleTimeoutSeconds`,
     then runs it with action `prune`.
   - Otherwise holds and reports why.
5. Applies a short cooldown after a successful command (60s after scale-up so
   new runners can register, 15s after scale-down/prune) before issuing the
   next command for that pool.

Reconciles skip the GitHub calls when the rate-limit floor is reached or when
the runner listing or queue fetch fails, so a failed lookup never triggers an
unsafe scale operation.

## Scale command protocol

The command runs through `/bin/sh -c` on POSIX and `cmd.exe /d /s /c` on
Windows, with a 60 second timeout. It inherits the server environment (so
`GH_TOKEN` / `GITHUB_TOKEN` and `GITHUB_API_URL` are available when set) and
receives these variables:

| Variable           | Meaning                                        |
| ------------------ | ---------------------------------------------- |
| `GHA_DASH_REPO`    | Repository (`owner/repo`).                     |
| `GHA_DASH_POOL`    | Pool label.                                    |
| `GHA_DASH_ACTION`  | `scale-up`, `scale-down` or `prune`.           |
| `GHA_DASH_TARGET`  | Desired number of online runners for the pool. |
| `GHA_DASH_QUEUED`  | Queued jobs matching the pool.                 |
| `GHA_DASH_RUNNING` | Running jobs matching the pool.                |
| `GHA_DASH_IDLE`    | Idle online runners in the pool.               |
| `GHA_DASH_BUSY`    | Busy online runners in the pool.               |
| `GHA_DASH_OFFLINE` | Offline registered runners in the pool.        |
| `GHA_DASH_ONLINE`  | `idle + busy`.                                 |
| `GHA_DASH_TOTAL`   | All registered runners in the pool.            |
| `GHA_DASH_REASON`  | Human-readable explanation of the decision.    |

The command should be idempotent and reconcile reality to `GHA_DASH_TARGET`
(for example: list containers labelled with the pool, remove extra idle or
offline containers, start missing JIT/ephemeral runner containers). Standard
output and standard error are discarded after a size cap, and never shown in
the UI or API, so the command may safely print diagnostics without leaking
tokens into the panel. A non-zero exit, signal or timeout is reported in the
pool status as an error and retried on the next reconcile.

## Bundled Docker socket scale script

`npm run build` also builds `dist/scale-pool.js` from `src/scale-pool.ts`. It
reconciles one pool from the `GHA_DASH_*` variables above without the Docker
CLI:

- It reads the pool's registered runners from the GitHub API
  (`GH_TOKEN`/`GITHUB_TOKEN`, `GITHUB_API_URL`) and local containers from the
  Docker Engine API over `GHA_DASH_DOCKER_SOCKET` (default
  `/var/run/docker.sock`; `\\.\pipe\docker_engine` on Windows; `DOCKER_HOST`
  with `unix://` or `npipe://` is also accepted).
- `scale-up` starts `GHA_DASH_TARGET - online` containers, labelled with
  `gha-dash.repo`, `gha-dash.pool` and `gha-dash.runner`, and pulls the image
  through the Docker API when it is missing locally. Stopped or unregistered
  pool containers are removed first.
- `scale-down` removes idle local containers (newest first) and deletes their
  runner registrations while keeping busy runners. It fails without changing
  anything when idle runners have no running local container.
- `prune` removes stopped, offline or orphaned pool containers and deletes
  offline runner registrations for the pool.
- Existing containers are matched by the `gha-dash.runner` label or by a
  container name equal to the runner name, so containers created with the
  Docker CLI are adopted when their name matches a runner in the pool. Label
  containers or recreate them through the script for reliable scale-down and
  prune.

Configuration comes from `--config <file>` or `GHA_DASH_SCALE_CONFIG`; see
[scale-pool.config.example.json](../scripts/scale-pool.config.example.json).
Copy it to `scale-pool.config.json` (gitignored) and adjust:

| Option             | Default                                                    | Description                                                                                                                                                 |
| ------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runnerImage`      | `myoung34/github-runner:latest`                            | Image for new runner containers (required for scale-up).                                                                                                    |
| `registration`     | `token`                                                    | `token` requests a repository registration token per reconcile; `jit` requests a JIT config per runner.                                                     |
| `runnerNamePrefix` | `gha-runner`                                               | Prefix for generated runner and container names.                                                                                                            |
| `labels`           | `[]`                                                       | Extra custom runner labels; the pool label is always added.                                                                                                 |
| `runnerEnv`        | `REPO_URL`, `RUNNER_TOKEN`, `RUNNER_NAME`, `RUNNER_LABELS` | Environment passed to runner containers. Placeholders: `{{repo}}`, `{{repoUrl}}`, `{{pool}}`, `{{runnerName}}`, `{{labels}}`, `{{token}}`, `{{jitConfig}}`. |
| `hostConfig`       | `{}`                                                       | Passed verbatim as Docker `HostConfig` (`Binds`, `Mounts`, `Memory`, `NanoCpus`, ...).                                                                      |
| `dockerSocket`     | platform default                                           | Docker Engine socket path.                                                                                                                                  |
| `githubApiUrl`     | `GITHUB_API_URL` or GitHub.com                             | GitHub REST base URL.                                                                                                                                       |
| `githubServerUrl`  | `GITHUB_SERVER_URL` or `https://github.com`                | Base URL for the `{{repoUrl}}` placeholder.                                                                                                                 |
| `runnerGroupId`    | `1`                                                        | Runner group used for JIT configs.                                                                                                                          |
| `pools`            | `{}`                                                       | Per-pool overrides keyed by pool label.                                                                                                                     |

The default `registration: token` needs `{{token}}` in `runnerEnv`; `jit` needs
`{{jitConfig}}`. The `token` and `jitConfig` values are the only secrets
injected into the container environment. Environment variables override the
config file: `GHA_DASH_RUNNER_IMAGE`, `GHA_DASH_RUNNER_LABELS`,
`GHA_DASH_RUNNER_NAME_PREFIX`, `GHA_DASH_RUNNER_ENV` (JSON object),
`GHA_DASH_RUNNER_HOST_CONFIG` (JSON object), `GHA_DASH_RUNNER_REGISTRATION`,
`GHA_DASH_RUNNER_GROUP_ID`, `GHA_DASH_DOCKER_SOCKET`, `DOCKER_HOST`,
`GITHUB_API_URL` and `GITHUB_SERVER_URL`.

If CI jobs bind-mount paths from the runner work directory, add the matching
host path to `hostConfig.Binds` or `hostConfig.Mounts`; the runner container
needs the same host-visible paths as manually created runners (see
[LOCAL-CI.md](LOCAL-CI.md#pairing-with-an-elastic-runner-pool)). Pre-pull large
runner images with `docker pull`: the panel kills the scale command after 60
seconds.

### Docker deployment

The image already contains `dist/scale-pool.js`. Copy the example config and
enable the autoscaling override:

```bash
cp scripts/scale-pool.config.example.json scale-pool.config.json
docker compose -f docker-compose.yml -f docker-compose.autoscale.yml up -d --build
```

`docker-compose.autoscale.yml` mounts `/var/run/docker.sock` and
`scale-pool.config.json` into the panel container, sets
`GHA_DASH_SCALE_CONFIG`, and adds the optional `DOCKER_GID` group so the
non-root container user can access the socket (set it to the socket's group
ID, for example `DOCKER_GID=$(stat -c '%g' /var/run/docker.sock)` on Linux).
On a native Windows host run `node dist/scale-pool.js --config
scale-pool.config.json`; its default socket is `\\.\pipe\docker_engine`. Then
configure the pool with `scaleCommand`:

```json
"scaleCommand": "node /app/dist/scale-pool.js --config /data/scale-pool.json"
```

Custom scale commands remain supported: any command following the protocol
above can drive a scale set, VM or other pool instead.

## Control and status API

- `GET /api/autoscaling` — current `config` and last `status`.
- `PUT /api/autoscaling` — validate and save the full autoscale configuration
  (JSON body, same-origin). Invalid values, unknown formats or repositories not
  watched by the panel return `400`.
- `POST /api/autoscaling/reconcile` — run one reconcile immediately and return
  the updated status (JSON body, same-origin).

Status per pool includes target, online/idle/busy/offline counts, queued and
running job counts, the planned action and reason, error (if any), and the last
command action/target/time.

## Limitations

- GitHub assigns jobs to online runners; local policy cannot change GitHub's
  queue order, priority or preemption.
- The panel ships the Docker socket scale script but not a runner image: the
  configured `runnerImage` and `runnerEnv` must match your runner image's
  registration contract. The default configuration targets
  `myoung34/github-runner` with a registration token.
- The script only stops idle runners that have a running local container;
  runners registered from another machine cannot be scaled down and make the
  scale-down command fail without changes.
- Autoscaling needs repository admin access to list runners, plus Actions read
  access for runs and jobs. See
  [token permissions](LOCAL-CI.md#token-permissions).
- Last-action status is in memory; restarting the panel clears it. Policy
  configuration persists in `config.json`.
