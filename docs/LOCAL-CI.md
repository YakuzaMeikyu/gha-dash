# Local CI panel

`gha-dash` is a local, GitHub Actions-style panel that sits next to an elastic
self-hosted runner pool. GitHub still schedules jobs; the runner pool controls
runner supply (warm or ephemeral containers registered with labels), and this
panel shows the resulting CI activity.

## What the panel reads

| Panel area      | GitHub API                                                                              | Data                                                                                      |
| --------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Actions         | `GET /repos/{owner}/{repo}/actions/runs` and `/runs/{run_id}/jobs`                      | Active runs (queued vs running from their jobs) and the latest completed run per workflow |
| Run detail      | `GET /repos/{owner}/{repo}/actions/runs/{run_id}` and `/jobs`                           | Jobs, steps, runner names, labels, durations, run status                                  |
| Job log         | `GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs`                                  | Log archive streamed and unzipped on the server, capped at 1 MiB                          |
| Runner pools    | `GET /repos/{owner}/{repo}/actions/runners`                                             | Self-hosted runners, status, busy flag, labels                                            |
| Actions buttons | `POST .../runs/{run_id}/rerun`, `/rerun-failed-jobs`, `/cancel`, `/jobs/{job_id}/rerun` | Re-run and cancel controls                                                                |
| Repo header     | `GET /repos/{owner}/{repo}` and `GET .../actions/workflows`                             | Default branch, push permission and active workflow IDs                                   |

The panel never calls Pull requests or Issues endpoints; the repository header
shows only a link to the repository, not PR or issue counts.

Active runs resolve their status from the jobs in their latest attempt, because
GitHub's workflow-run and check-suite aggregates can lag behind the jobs. A run
shows **Running** only while at least one job is in progress; when every
unfinished job is waiting for a runner, the run shows **Queued**. The check
suite is still read when the jobs have all finished (for the conclusion) or when
job statuses are unavailable.

Runs and job details are polled; job logs are downloaded only when you press
**View log**. Runner listings are cached for 45 seconds, share in-flight
requests and are skipped when the GitHub rate-limit floor is reached.

## Pairing with an elastic runner pool

A runner pool controller (for example JIT/ephemeral runner containers or a
scale-set controller) registers runners against the repository with custom
labels such as `ci-checks` (CI checks) and `ci-deploy` (deploy).
The panel does not schedule jobs itself — GitHub matches queued jobs to online
runners with matching labels.

The Runners page groups registered runners by those custom labels and reports
idle, busy and offline counts per pool, alongside the queued and running runs
from the watched repositories. As the pool scales up or down, the pool cards
and the queue tables change with the next refresh.

The panel can also drive the pool capacity itself: configure an autoscaling
policy per pool on the Runners page (**Edit policies**). Each reconcile counts
queued and running jobs with matching labels, computes a target between `min`
and `max`, and runs the pool's `scaleCommand` with the target and current
counts in `GHA_DASH_*` environment variables. The command is responsible for
starting/stopping runner containers (for example JIT or ephemeral runners).
Capacity counts and `min`/`max` are scoped to the panel's own machine instance:
runners carry a `gha-dash-instance-<instanceId>` label, so several machines can
watch the same pool without sharing runner counts. The built-in
`dist/scale-pool.js` does this through the Docker Engine socket and GitHub API
using a JSON config file; see [AUTOSCALING.md](AUTOSCALING.md) for the policy
model, per-machine instance scope, environment contract, config reference and
examples.

Because the panel reads standard GitHub runner registrations, it works with any
pool implementation: warm containers, JIT ephemeral runners, scale sets, or
manually started runners.

## Token permissions

The token comes from `GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`.

| Capability                           | Required access                                 |
| ------------------------------------ | ----------------------------------------------- |
| List runs and job details            | Actions: read                                   |
| Download job logs                    | Actions: read                                   |
| List self-hosted runners             | Repository admin                                |
| Re-run / cancel runs and re-run jobs | Actions: write                                  |
| Trigger `workflow_dispatch`          | Actions: write + workflow scope for `gh` tokens |
| Repository metadata and discovery    | Metadata: read                                  |

A fine-grained token does not need Pull requests or Issues permissions. If a
repository cannot list runners, only that repository's pool card shows an
error; the rest of the panel keeps working.

## Environment variables

| Variable                    | Purpose                                                 |
| --------------------------- | ------------------------------------------------------- |
| `GH_TOKEN` / `GITHUB_TOKEN` | Use a token directly instead of calling `gh auth token` |
| `GHA_DASH_REPOS`            | Pin the watched repositories (`owner/repo,owner/other`) |
| `GHA_DASH_CONFIG_DIR`       | Directory for `config.json` and `cache.json`            |
| `GHA_DASH_HOST`             | Bind address (default `127.0.0.1`)                      |
| `GHA_DASH_PORT`             | Server port unless `--port` is passed                   |
| `GHA_DASH_REFRESH_INTERVAL` | Seconds between full refreshes, overriding config       |
| `GITHUB_API_URL`            | REST base URL (default `https://api.github.com`)        |

In the container there is no `gh` CLI, so `GH_TOKEN` is required. The Docker
image binds `0.0.0.0` internally and Compose publishes it on `127.0.0.1` only;
settings and cache persist in the `gha-dash-data` volume. See
[Docker](../README.md#docker).

## HTTP API used by the UI

- `GET /api/workflows` — grouped runs, errors, rate limit
- `GET /api/runs/:owner/:repo/:runId` — run plus jobs and steps
- `POST /api/runs/:owner/:repo/:runId/rerun` — body `{ "failedOnly": true|false }`
- `POST /api/runs/:owner/:repo/:runId/cancel`
- `POST /api/jobs/:owner/:repo/:jobId/rerun`
- `GET /api/jobs/:owner/:repo/:jobId/log` — `{ log, truncated, bytes }`
- `GET /api/runners` — runner pools per watched repo; `?refresh=1` bypasses the 45s cache
- `GET /api/autoscaling` — autoscaling config and last pool status
- `PUT /api/autoscaling` — save autoscaling policies (JSON, same-origin)
- `POST /api/autoscaling/reconcile` — run one reconcile immediately (JSON, same-origin)
- `GET /api/events` — server-sent events emitted after background refreshes

State-changing routes (`dispatch`, `rerun`, `cancel`) require
`Content-Type: application/json`, reject cross-origin `Origin` headers and only
act on repositories selected in the panel.

## Limitations

- Defaults to GitHub.com; set `GITHUB_API_URL` to point at a GitHub Enterprise Server REST endpoint. The UI links still use github.com URLs.
- Autoscaling computes target capacity and invokes the configured scale
  command; the command (not the panel) owns runner containers, images and
  registration. GitHub still assigns queued jobs to online runners.
- Job logs are truncated at 1 MiB in the panel; use the GitHub link on a job for
  the complete log.
- The runner list requires repository admin access. The queue is derived from
  the cached workflow runs and is an estimate of GitHub's internal queue order,
  which GitHub does not expose.
