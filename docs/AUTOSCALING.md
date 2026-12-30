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
      "scaleCommand": "node C:/ci/scale-pool.mjs"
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

Example (Node.js, Docker CLI on the same host):

```js
import { execFileSync } from "node:child_process";

const pool = process.env.GHA_DASH_POOL;
const target = Number(process.env.GHA_DASH_TARGET);
const label = `gha-dash.runner.pool=${pool}`;
const existing = execFileSync(
  "docker",
  ["ps", "-a", "--filter", `label=${label}`, "--format", "{{.Names}}"],
  { encoding: "utf8" },
)
  .split(/\r?\n/)
  .filter(Boolean);

while (existing.length > target) {
  const name = existing.pop();
  execFileSync("docker", ["rm", "-f", name]);
}

while (existing.length < target) {
  const name = `gha-runner-${pool}-${Date.now()}-${existing.length}`;
  execFileSync("docker", [
    "run",
    "-d",
    "--name",
    name,
    "--label",
    label,
    "your-runner-image:latest",
  ]);
  existing.push(name);
}
```

The image and container arguments must come from your own runner image: the
official Actions runner takes a JIT configuration or registration token, and
the exact environment variable or entrypoint differs per image. The command
above is a structural example, not a complete runner launcher.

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
- The panel does not ship a runner image or launcher. Your scale command owns
  container lifecycle, registration/JIT tokens, labels and cleanup.
- Autoscaling needs repository admin access to list runners, plus Actions read
  access for runs and jobs. See
  [token permissions](LOCAL-CI.md#token-permissions).
- Last-action status is in memory; restarting the panel clears it. Policy
  configuration persists in `config.json`.
