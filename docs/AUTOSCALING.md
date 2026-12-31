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
| `pools[].min`        | Minimum online runners on this machine (target floor), 0–1000.       |
| `pools[].max`        | Maximum online runners on this machine (target ceiling), 0–1000.     |
| `idleTimeoutSeconds` | Delay before scaling down idle capacity or pruning offline runners.  |
| `scaleCommand`       | Shell command that reconciles the pool to the requested target.      |

## Per-machine capacity

GitHub lists every self-hosted runner registered to a repository, whichever
machine registered it. To keep `min`, `max` and the online capacity counts local
to one machine, every panel installation owns a stable `instanceId` stored in
`config.json` (generated on first start; set `GHA_DASH_INSTANCE_ID` to pin it,
for example in `docker-compose.yml` or `.env`). Runners managed by that panel
carry the label `gha-dash-instance-<instanceId>` (lowercase).

- The autoscaler only counts runners labelled for this panel instance, so
  another machine's runners never satisfy this machine's target, `min` or
  `max`, and are never scaled down or pruned by this machine.
- The `gha-dash-instance-*` label is bookkeeping only; it is hidden from the
  Runners page pool grouping and does not change job matching.
- The GitHub queue (`queued + running` jobs) is shared: each machine computes
  its own target from the shared demand and its own `min`/`max`, and scales
  only its own runners. With several machines watching the same pool, total
  online capacity can exceed the shared demand and can reach the sum of their
  maxima.
- Scale commands receive `GHA_DASH_INSTANCE_ID` and
  `GHA_DASH_INSTANCE_LABEL`; custom commands must register runners with that
  label so the panel can count and scale them. The bundled Docker script does
  this automatically and adopts unlabelled runners that have a local container
  by adding the label through the GitHub API.

Each reconcile cycle:

1. Reads active workflow runs from GitHub and lists their incomplete jobs,
   grouped by the same custom pool labels used by the Runners page.
2. Reads registered runners for the watched repositories (cached for 45s) and
   keeps only runners labelled for this panel instance.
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

| Variable                  | Meaning                                                               |
| ------------------------- | --------------------------------------------------------------------- |
| `GHA_DASH_REPO`           | Repository (`owner/repo`).                                            |
| `GHA_DASH_POOL`           | Pool label.                                                           |
| `GHA_DASH_ACTION`         | `scale-up`, `scale-down` or `prune`.                                  |
| `GHA_DASH_TARGET`         | Desired number of online runners for the pool.                        |
| `GHA_DASH_QUEUED`         | Queued jobs matching the pool.                                        |
| `GHA_DASH_RUNNING`        | Running jobs matching the pool.                                       |
| `GHA_DASH_IDLE`           | Idle online runners in the pool.                                      |
| `GHA_DASH_BUSY`           | Busy online runners in the pool.                                      |
| `GHA_DASH_OFFLINE`        | Offline registered runners in the pool.                               |
| `GHA_DASH_ONLINE`         | `idle + busy`.                                                        |
| `GHA_DASH_TOTAL`          | All registered runners in the pool.                                   |
| `GHA_DASH_REASON`         | Human-readable explanation of the decision.                           |
| `GHA_DASH_INSTANCE_ID`    | This panel installation's runner instance id.                         |
| `GHA_DASH_INSTANCE_LABEL` | Runner label marking this machine (`gha-dash-instance-<instanceId>`). |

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
  (`GH_TOKEN`/`GITHUB_TOKEN`, `GITHUB_API_URL`), keeps only runners labelled
  for the panel instance from `GHA_DASH_INSTANCE_ID`, and reads local
  containers from the Docker Engine API over `GHA_DASH_DOCKER_SOCKET` (default
  `/var/run/docker.sock`; `\\.\pipe\docker_engine` on Windows; `DOCKER_HOST`
  with `unix://` or `npipe://` is also accepted).
- New runner registrations include `gha-dash-instance-<instanceId>` in their
  labels (through `{{labels}}` or the JIT config) in addition to the pool and
  configured labels.
- Existing local pool containers whose runner has no instance label yet are
  adopted: the script adds this machine's instance label to that runner
  through the GitHub API before counting it, so runners created before the
  upgrade or through the Docker CLI are not duplicated or removed.
- `scale-up` starts `GHA_DASH_TARGET - online` containers, labelled with
  `gha-dash.repo`, `gha-dash.pool` and `gha-dash.runner`, and pulls the image
  through the Docker API when it is missing locally. Stopped or unregistered
  pool containers are removed first.
- `scale-down` removes idle local containers (newest first) and deletes their
  runner registrations while keeping busy runners. It fails without changing
  anything when idle runners have no running local container. Other machines'
  runners are never counted or removed.
- `prune` removes stopped, offline or orphaned local pool containers and
  deletes offline runner registrations owned by this panel instance.
- Existing containers are matched by the `gha-dash.runner` label or by a
  container name equal to the runner name, so containers created with the
  Docker CLI are adopted when their name matches a runner in the pool. Label
  containers or recreate them through the script for reliable scale-down and
  prune.

Configuration comes from `--config <file>` or `GHA_DASH_SCALE_CONFIG`; see
[scale-pool.config.example.json](../scripts/scale-pool.config.example.json).
Copy it to `scale-pool.config.json` (gitignored) and adjust:

| Option             | Default                                                    | Description                                                                                                                                                                                                                                                            |
| ------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runnerImage`      | `myoung34/github-runner:latest`                            | Image for new runner containers (required for scale-up).                                                                                                                                                                                                               |
| `registration`     | `token`                                                    | `token` requests a repository registration token per reconcile; `jit` requests a JIT config per runner.                                                                                                                                                                |
| `runnerNamePrefix` | `gha-runner`                                               | Prefix for generated runner and container names.                                                                                                                                                                                                                       |
| `labels`           | `[]`                                                       | Extra custom runner labels; the pool label is always added.                                                                                                                                                                                                            |
| `runnerEnv`        | `REPO_URL`, `RUNNER_TOKEN`, `RUNNER_NAME`, `RUNNER_LABELS` | Environment passed to runner containers. Placeholders: `{{repo}}`, `{{repoUrl}}`, `{{pool}}`, `{{runnerName}}`, `{{labels}}`, `{{token}}`, `{{jitConfig}}`.                                                                                                            |
| `hostConfig`       | `{}`                                                       | Passed verbatim as Docker `HostConfig` (`Binds`, `Mounts`, `Memory`, `NanoCpus`, ...).                                                                                                                                                                                 |
| `dockerSocket`     | platform default                                           | Docker Engine socket path.                                                                                                                                                                                                                                             |
| `githubApiUrl`     | `GITHUB_API_URL` or GitHub.com                             | GitHub REST base URL.                                                                                                                                                                                                                                                  |
| `githubServerUrl`  | `GITHUB_SERVER_URL` or `https://github.com`                | Base URL for the `{{repoUrl}}` placeholder.                                                                                                                                                                                                                            |
| `runnerGroupId`    | `1`                                                        | Runner group used for JIT configs.                                                                                                                                                                                                                                     |
| `runnerWorkdir`    | unset                                                      | Host-visible work root shared by the host and the runner container at the same absolute path (for example `/gha-work`). Sets `RUNNER_WORKDIR=<dir>/{{runnerName}}` unless `runnerEnv` already defines it, bind-mounts `<dir>:<dir>`, and adds the `docker-jobs` label. |
| `hostNetwork`      | `false`                                                    | When `true`, sets `hostConfig.NetworkMode` to `host` and adds the `docker-jobs` label. Throws when `hostConfig.NetworkMode` is set to another value.                                                                                                                   |
| `gitMirror`        | unset                                                      | Git mirror cache: `{ "repos": ["owner/repo"], "volume": "gha-git-mirror", "mountPath": "/git-mirror" }`. `repos` is required; `volume` and `mountPath` have those defaults.                                                                                            |
| `pools`            | `{}`                                                       | Per-pool overrides keyed by pool label.                                                                                                                                                                                                                                |

The default `registration: token` needs `{{token}}` in `runnerEnv`; `jit` needs
`{{jitConfig}}`. The `token` and `jitConfig` values are the only secrets
injected into the container environment. Environment variables override the
config file: `GHA_DASH_RUNNER_IMAGE`, `GHA_DASH_RUNNER_LABELS`,
`GHA_DASH_RUNNER_NAME_PREFIX`, `GHA_DASH_RUNNER_ENV` (JSON object),
`GHA_DASH_RUNNER_HOST_CONFIG` (JSON object), `GHA_DASH_RUNNER_REGISTRATION`,
`GHA_DASH_RUNNER_GROUP_ID`, `GHA_DASH_DOCKER_SOCKET`, `DOCKER_HOST`,
`GHA_DASH_INSTANCE_ID`, `GHA_DASH_RUNNER_WORKDIR`, `GHA_DASH_HOST_NETWORK`
(`true`/`false`), `GHA_DASH_GIT_MIRROR` (JSON object), `GITHUB_API_URL` and
`GITHUB_SERVER_URL`.

`gitMirror` requires no manual `GIT_CONFIG_*` entries: the script bind-mounts
`<volume>:<mountPath>:ro`, appends entries after any `GIT_CONFIG_KEY_n` already
in `runnerEnv`, and rewrites both `<githubServerUrl>/<owner>/<repo>` and its
`.git` form to `file://<mountPath>/<owner>__<repo>.git`. The `owner__repo` directory name keeps repositories with the
same basename in different owners apart. `hostConfig.Binds` must be an array of
strings (or omitted) when `runnerWorkdir` or `gitMirror` is used.

If CI jobs bind-mount paths from the runner work directory, set `runnerWorkdir`
(or add the matching host path to `hostConfig.Binds` / `hostConfig.Mounts`);
the runner container needs the same host-visible paths as manually created
runners (see
[LOCAL-CI.md](LOCAL-CI.md#pairing-with-an-elastic-runner-pool)). Pre-pull large
runner images with `docker pull`: the panel kills the scale command after 60
seconds.

### Containerized runners and Docker jobs

The bundled script starts each runner as a container, and the default
`hostConfig.Binds` mounts the host Docker socket into it. Jobs that call
`docker run`, `docker build` or `docker pull` therefore talk to the host Docker
daemon, and two default assumptions break:

- **Workspace path**: the runner's default work directory is `/_work`, so the
  checkout lives at `/_work/<runner-name>/<repo>/<repo>` inside the runner
  container. When a job passes that path to the host daemon (for example
  `docker run -v $PWD/gateway:/src ...` or
  `docker run -v $PWD/scripts:/scripts:ro ...`), the host has no such directory,
  Docker creates an empty one, and the container fails or times out. Symptoms
  include `error: could not find 'Cargo.toml' in '/src'`, an empty `/scripts`
  for the mock-services container, and readiness checks reporting
  `ECONNREFUSED`.
- **Published ports**: a job process runs inside the runner container, so its
  `127.0.0.1` is the runner container's loopback, not the host's. A service
  started with `docker run -p 127.0.0.1:<port>:...` and polled at
  `http://127.0.0.1:<port>` from the job is unreachable even when the service is
  healthy.

To run Docker-dependent jobs on containerized runners:

1. Give the runner a work directory that exists at the same absolute path on the
   host and inside the runner container. Set `runnerWorkdir` to the host root
   (for example `/gha-work`) in the scale-pool config: the script sets
   `RUNNER_WORKDIR=/gha-work/{{runnerName}}` (supported by the default
   `myoung34/github-runner` image) unless `runnerEnv` already defines it, and
   bind-mounts `/gha-work:/gha-work`. The equivalent manual config is
   `RUNNER_WORKDIR=/gha-work/{{runnerName}}` plus `/gha-work:/gha-work`; the job
   then runs in `/gha-work/<runner-name>/<repo>/<repo>`, which the host daemon
   resolves to the same checkout. Create `/gha-work` on the host before scaling
   up so Docker does not create a root-owned bind source.
2. Share the host network namespace when jobs publish or consume `127.0.0.1`
   ports: set `hostNetwork: true`, which sets `hostConfig.NetworkMode` to
   `host`. Linux supports this natively; Docker Desktop needs a version with
   host networking support. Job-started services then bind host loopback
   directly and the job reaches them at `127.0.0.1:<port>`. With host
   networking, point the proxy variables at an address the runner container can
   reach: on Docker Desktop use `http://host.docker.internal:<port>`
   (`127.0.0.1` was refused there in testing); on Linux a proxy bound to
   `127.0.0.1` is reachable at `127.0.0.1:<port>`.
3. Route Docker-dependent workflows to compatible capacity when a deployment
   also has native or plain containerized runners. `runnerWorkdir` and
   `hostNetwork` automatically add the `docker-jobs` label; you can also add
   other labels through `labels`. Use the label in the workflow, for example
   `runs-on: [self-hosted, <pool-label>, docker-jobs]`. Workflows without that
   label can stay on native runners, where the path and loopback assumptions
   hold.

The proxy settings in `runnerEnv` only cover processes started inside the
runner container. Base images pulled by `docker build` are fetched by the host
Docker daemon, so the daemon needs its own proxy configuration; `docker info`
lists the active `HTTP Proxy` and `HTTPS Proxy` values.

[scale-pool.config.containerized-runner.example.json](../scripts/scale-pool.config.containerized-runner.example.json)
combines these settings with the proxy and git-mirror configuration:

- `runnerWorkdir` is `/gha-work`: the script sets
  `RUNNER_WORKDIR=/gha-work/{{runnerName}}` and binds `/gha-work:/gha-work`
  alongside `/var/run/docker.sock`.
- `hostNetwork` is `true`, so `hostConfig.NetworkMode` is `host` and ports
  published by job-started services are reachable at `127.0.0.1`. Both
  settings add the `docker-jobs` label.
- `runnerEnv` sets `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` to the host proxy.
- `gitMirror` lists `owner/repo` and uses the default `gha-git-mirror` volume at
  `/git-mirror`: the script binds `gha-git-mirror:/git-mirror:ro` and generates
  `GIT_CONFIG_*` entries that rewrite `https://github.com/owner/repo` to
  `file:///git-mirror/owner__repo.git`. Replace `owner/repo` in `gitMirror.repos`
  with your repositories. The volume must already exist and hold a bare mirror
  at `/git-mirror/<owner>__<repo>.git` before runners scale up; drop `gitMirror`
  when you do not use a git mirror.

The optional git-mirror service in
[docker-compose.runner-cache.yml](../docker-compose.runner-cache.yml) creates
and refreshes those bare mirrors in the `gha-git-mirror` volume:

```bash
GHA_DASH_MIRROR_REPOS=owner/repo,owner/other docker compose -f docker-compose.runner-cache.yml up -d
```

Set `GHA_DASH_MIRROR_REPOS` (and `GIT_MIRROR_HTTP_PROXY` /
`GIT_MIRROR_HTTPS_PROXY` when the mirror needs a proxy) in `.env`; keep the
same list in `gitMirror.repos`. The service authenticates with `GH_TOKEN`
through `http.extraHeader`, so the token is not written into the mirror's git
config, and it stores nothing else in the volume.

Troubleshooting:

- `error: could not find 'Cargo.toml' in '/src'`, an empty `/scripts` mount or
  mock-services `ECONNREFUSED`: the host daemon received a runner-internal
  workspace path. Check `docker inspect <runner-name> --format '{{json .HostConfig.Binds}}'`,
  confirm the job working directory is under `/gha-work`, and confirm from the
  host that `/gha-work/<runner-name>/<repo>/<repo>/scripts` exists.
- `ECONNREFUSED 127.0.0.1:<port>` from a job while the service container is
  running: check `docker inspect <runner-name> --format '{{.HostConfig.NetworkMode}}'`
  reports `host`. If `curl http://127.0.0.1:<port>/healthz` succeeds on the host
  but not in the job, the runner is not sharing the host network namespace.
- If `docker build` stalls while pulling a base image, check `docker info` for
  the daemon proxy: the daemon, not `runnerEnv`, downloads the image layers.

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

### Host Docker proxy and base image cache

Jobs that mount `/var/run/docker.sock` and run `docker build` or `docker pull`
talk to the host Docker daemon (or BuildKit), not to processes inside the runner
container:

- `runnerEnv` entries such as `HTTP_PROXY` / `HTTPS_PROXY` only affect processes
  started in the runner container (for example `actions/checkout` or
  `npm install`). They do not configure image pulls performed by the daemon.
- Base images such as `rust:1.85-bookworm`, `debian:bookworm-slim` and
  `node:26-bookworm-slim` are resolved and pulled by the daemon. Locally loaded
  or tagged images (`docker load`, `crane pull`) are not a substitute: BuildKit
  can still re-resolve and pull missing layers from the registry, stalling the
  job when Docker Hub is slow.

Configure the daemon to use a proxy that can reach Docker Hub:

- Docker Desktop: **Settings → Resources → Proxies → Manual proxy
  configuration**; set both HTTP and HTTPS to the host proxy, for example
  `http://127.0.0.1:12450`. Do not use `host.docker.internal` in this field: the
  Docker Desktop backend cannot resolve it (`lookup host.docker.internal: no such
host`). Restart Docker Desktop after changing the setting.
- Linux (systemd): add a drop-in such as
  `/etc/systemd/system/docker.service.d/http-proxy.conf`:

  ```ini
  [Service]
  Environment="HTTP_PROXY=http://127.0.0.1:12450"
  Environment="HTTPS_PROXY=http://127.0.0.1:12450"
  Environment="NO_PROXY=localhost,127.0.0.1,.local"
  ```

  then run `sudo systemctl daemon-reload && sudo systemctl restart docker`. The
  proxy must listen on an address reachable from the Docker daemon.

Verify that the daemon picked up the proxy:

```bash
docker info
```

The output lists `HTTP Proxy` and `HTTPS Proxy` when they are active. Then
pre-pull the base images while the daemon proxy works and warm each job's build
cache once before scaling runners:

```bash
docker pull rust:1.85-bookworm
docker pull debian:bookworm-slim
docker pull node:26-bookworm-slim
docker build -t build-check \
  --build-arg RUST_IMAGE=rust:1.85-bookworm \
  --build-arg RUNTIME_IMAGE=debian:bookworm-slim \
  -f gateway/Dockerfile gateway
```

Adjust the image list and build command to the `ARG`/`FROM` lines and paths in
your jobs' Dockerfiles. After a proxy change, `docker pull <base>` and the job's
`docker build` are the quick self-checks: a job that stalls at
`resolve docker.io/library/...` or layer download will keep timing out until the
daemon itself can pull quickly.

Docker Desktop also injects its proxy settings into container environments. If
Compose defines `extra_hosts: ["host.docker.internal:host-gateway"]`, containers
may resolve `host.docker.internal` to an unreachable gateway while the proxy is
only reachable through Docker Desktop's own mapping, producing network errors
such as `Client network socket disconnected before secure TLS connection was
established`. Use one consistent proxy address for the daemon and containers, or
remove the conflicting `extra_hosts` entry from the `gha-dash` service on Docker
Desktop.

### Proxy-less environments

When the runner host has no usable proxy (or the proxy cannot reach GitHub),
the network problem moves into the deployment layer: DNS, the GitHub HTTPS
handshake and package registries. The recipe below was measured on Windows +
Docker Desktop with self-hosted runner containers running Docker-in-Docker on
persistent volumes. It stays in the deployment layer: it does not change the
autoscaling algorithm and coexists with `runnerEnv` / `hostConfig`.

#### DNS: DoH, TCP probes and a hosts watchdog

A host whose system DNS cannot resolve `github.com` / `api.github.com` can still
resolve and pin addresses itself:

- The runner entrypoint resolves A records through AliDNS DoH
  (`https://dns.alidns.com/resolve` with
  `accept: application/dns-json`) for `github.com`, `api.github.com`,
  `codeload.github.com`, `ssh.github.com` and the Actions service hostnames
  (`tokenghub`, `broker`, `run-actions` and `results-receiver` under
  `actions.githubusercontent.com`).
- Candidates are the DoH answers plus a configured fallback list. Each candidate
  is probed on TCP/443 and the first reachable address is written to
  `/etc/hosts` with a `# actions-runner-doh` marker on the line, so the file can
  be rewritten in place without touching the other entries.
- A background watchdog re-probes the pinned addresses every 45 seconds. When a
  pinned address stops answering it resolves/probes again and rewrites the hosts
  entries in place; the runner is not restarted, so running jobs are not
  interrupted.
- `/etc/hosts` is usually a bind mount created by Docker, so the file is
  rewritten in place (`cat tmp > /etc/hosts`) instead of being replaced with
  `mv`, which fails with a busy mount point.

[`scripts/runner-no-proxy-entrypoint.sh`](../scripts/runner-no-proxy-entrypoint.sh)
implements this flow. Build a derived runner image that runs it before the stock
`myoung34/github-runner` entrypoint:

```bash
docker build -f scripts/runner-no-proxy.Dockerfile.example -t github-runner-no-proxy .
```

The derived image (`scripts/runner-no-proxy.Dockerfile.example`) keeps the
upstream `CMD` and prepends the helper to the original `/entrypoint.sh`:

```dockerfile
FROM myoung34/github-runner:latest
COPY scripts/runner-no-proxy-entrypoint.sh /usr/local/bin/runner-no-proxy-entrypoint.sh
RUN chmod +x /usr/local/bin/runner-no-proxy-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/runner-no-proxy-entrypoint.sh", "/entrypoint.sh"]
CMD ["./bin/Runner.Listener", "run", "--startuptype", "service"]
```

Use the derived image as `runnerImage` (or `GHA_DASH_RUNNER_IMAGE`). The
helper's behavior is configured through `runnerEnv`:

| Environment variable         | Default                          | Effect                                                                                                                          |
| ---------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GHA_DASH_DOH_ENABLED`       | `true`                           | Resolve and pin addresses before running the wrapped entrypoint.                                                                |
| `GHA_DASH_DOH_HOSTS`         | `github.com` + listed hosts      | Space- or comma-separated hostnames to resolve and pin.                                                                         |
| `GHA_DASH_DOH_FALLBACK_IPS`  | unset                            | Fallback candidates: bare IPs for every host or `host=ip1\|ip2` entries, for example `github.com=20.205.243.166\|140.82.121.4`. |
| `GHA_DASH_DOH_URL`           | `https://dns.alidns.com/resolve` | DoH JSON endpoint (`?name=<host>&type=A` is appended).                                                                          |
| `GHA_DASH_DOH_INTERVAL`      | `45`                             | Seconds between watchdog probes; `0` or `GHA_DASH_DOH_WATCHDOG=false` disables the watchdog loop.                               |
| `GHA_DASH_DOH_PROBE_TIMEOUT` | `3`                              | Seconds for each DoH request and TCP/443 probe.                                                                                 |
| `GHA_DASH_DOH_HOSTS_FILE`    | `/etc/hosts`                     | Hosts file that is rewritten in place; non-marker lines are preserved.                                                          |
| `GHA_DASH_DOH_MARKER`        | `# actions-runner-doh`           | Line suffix marking managed entries; lines containing it are rewritten on each refresh.                                         |
| `GHA_DASH_GIT_SSH_OVER_443`  | `false`                          | Also write the git and SSH configuration for Git over SSH on port 443 (see below).                                              |
| `GHA_DASH_RUNNER_HOME`       | `/home/runner`, else `$HOME`     | Home directory whose `.gitconfig` receives `url.git@github.com:.insteadOf` and `safe.directory` when SSH over 443 is enabled.   |
| `GHA_DASH_SSH_CONFIG_DIR`    | `/etc/ssh/ssh_config.d`          | Directory for the `gha-dash-github.conf` SSH drop-in.                                                                           |
| `GHA_DASH_SSH_KNOWN_HOSTS`   | `/etc/ssh/ssh_known_hosts`       | Global known-hosts file filled once with `ssh-keyscan -p 443 ssh.github.com`.                                                   |
| `GHA_DASH_GITCONFIG`         | `<runner home>/.gitconfig`       | Override the git config path written for SSH over 443.                                                                          |

Run the helper with `--once` to resolve, pin and exit without starting the
watchdog and without executing the wrapped entrypoint; this is useful for
checking `/etc/hosts` and DNS behavior inside a container. Without `--once`, the
helper execs its arguments after starting the watchdog.

#### Git over SSH on port 443

HTTPS to `github.com` can time out while `ssh.github.com:443` still connects.
When `GHA_DASH_GIT_SSH_OVER_443=true`, the helper routes Git over that port:

- `/etc/ssh/ssh_config.d/gha-dash-github.conf` maps `Host github.com` to
  `HostName ssh.github.com`, `Port 443`, `User git`, `ConnectTimeout 15`,
  `ServerAliveInterval 10` and `ServerAliveCountMax 3`.
- `<runner home>/.gitconfig` gets
  `[url "git@github.com:"] insteadOf = https://github.com/` and
  `[safe] directory = *`.
- `/etc/ssh/ssh_known_hosts` gets `ssh-keyscan -p 443 ssh.github.com` once; the
  scan is skipped when `[ssh.github.com]:443` is already present.

Provide a read-only deploy key in the runner's persistent home volume
(`/home/runner/.ssh/id_ed25519`, mode `0600`, owned by the runner user) or as a
mounted secret; never bake the key into the image, the repository or the
compose file. `actions/checkout` still performs its default shallow clone, so
jobs that request full history (`fetch-depth: 0`) remain slow; combine this
with `gitMirror` / `docker-compose.runner-cache.yml` for those jobs.

#### Dependencies, toolchains and Docker layers

- **npm**: point the tested repository's `.npmrc` at a reachable registry, for
  example `registry=https://registry.npmmirror.com` with `fund=false` and
  `audit=false`. Keep the runner `HOME` on a persistent volume so the npm cache
  is reused across jobs.
- **setup-node**: pre-seed the tool cache from the Node version already in the
  runner image: copy Node 26 to
  `/opt/hostedtoolcache/node/<version>/x64/{bin,lib,include}` and create
  `/opt/hostedtoolcache/node/<version>/x64.complete`. `actions/setup-node@v4`
  then reports `Found in cache` instead of downloading from `nodejs.org`.
- **Rust / Cargo**: when jobs build inside per-worker Docker-in-Docker, build a
  mirrored base image once per Docker data-root. Start from
  `rust:1.85-bookworm`, add `/usr/local/cargo/config.toml`:

  ```toml
  [source.crates-io]
  replace-with = "rsproxy-sparse"
  [source.rsproxy-sparse]
  registry = "sparse+https://rsproxy.cn/index/"
  ```

  tag the result as `rust:1.85-bookworm` (and label it, for example
  `cargo-mirror=rsproxy`), idempotently skipping when the tag and label already
  exist. `docker build --build-arg RUST_IMAGE=rust:1.85-bookworm` then hits the
  local image and does not fetch crates from crates.io. Reuse build artifacts by
  pointing the Cargo target directory or `CARGO_TARGET_CACHE_DIR` at the
  persistent home volume.

- **DinD layer cache**: keep each worker's Docker data-root on a dedicated
  persistent volume with `overlay2`, so later builds reuse layers and base
  images. Do not combine `vfs` with frequent forced restarts: we hit
  `failed to solve: failed to prepare ... stat /var/lib/docker/vfs/dir/<id>: no
such file or directory`, and restarting the container does not repair the
  metadata. Stop the worker container, delete that worker's Docker data volume
  and recreate it; keep the config/home volume so the runner registration
  survives.
- With the bundled scale-pool script jobs talk to the host Docker daemon rather
  than a per-worker DinD; in that setup the host daemon needs the mirrored base
  images and its own proxy, as described in
  [Host Docker proxy and base image cache](#host-docker-proxy-and-base-image-cache).

#### gha-dash panel on a network without usable DNS

- Pin a reachable `api.github.com` address in the compose file when the host
  cannot resolve it, then restart the panel:

  ```yaml
  services:
    gha-dash:
      extra_hosts:
        - api.github.com:20.205.243.168
  ```

- Set `GHA_DASH_REFRESH_INTERVAL=300` in `.env` and keep `rateLimitFloor` (for
  example the default `500`) so refreshes stop below the floor. ETag
  conditional requests and the Actions-only refresh (no Pull requests or Issues
  calls) keep each refresh to fewer API requests.
- The panel's pinned IP is static: unlike the runner watchdog, nothing updates
  it. When GitHub changes that address, update `extra_hosts` and restart the
  container.

#### Measured result and limits

- In the measured setup the runner pool failed five consecutive infrastructure
  jobs before these changes (Docker `vfs` volume corruption and a DinD bridge
  overlapping the host subnet, producing DNS `EAI_AGAIN`). After the changes two
  runs of the same commit were green: six executed jobs succeeded and `deploy`
  was skipped.
- This only addresses DNS, handshakes and dependency sources; it does not
  improve GitHub's own bandwidth. Full-history `fetch-depth: 0` checkouts stay
  slow, and the panel still depends on one pinned address and the API quota.
  Add the local git mirror from
  [Containerized runners and Docker jobs](#containerized-runners-and-docker-jobs)
  where full history matters.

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
  runners registered from another machine are outside this panel's instance and
  are ignored. Custom scale commands must apply `GHA_DASH_INSTANCE_LABEL` to
  their runners to be counted.
- The GitHub queue is shared across machines running the same pool; each machine
  independently applies its own `min`/`max` to that demand, so total online
  capacity can exceed the queued/running job count.
- Pre-upgrade runners whose containers no longer exist keep their old
  unlabelled registration until removed manually or adopted; runners with a
  local container are adopted automatically on the next scale command.
- Autoscaling needs repository admin access to list runners and add runner
  labels, plus Actions read access for runs and jobs. See
  [token permissions](LOCAL-CI.md#token-permissions).
- Last-action status is in memory; restarting the panel clears it. Policy
  configuration and the machine instance id persist in `config.json`.
