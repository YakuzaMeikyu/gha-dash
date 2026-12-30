import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

function listen(server) {
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen(server.address().port);
    });
  });
}

function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createServer();
    probe.once("error", rejectPort);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolvePort(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function makeFakeGitHub(state) {
  const activeRun = {
    id: 501,
    run_number: 9,
    workflow_id: 1,
    name: "ci",
    head_branch: "main",
    head_sha: "0123456789abcdef",
    status: "queued",
    conclusion: null,
    created_at: "2026-12-30T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z",
    run_started_at: null,
    html_url: "https://github.com/demo/app/actions/runs/501",
    display_title: "demo",
    path: ".github/workflows/ci.yml",
    event: "push",
    actor: { login: "tester" },
  };
  const activeJob = {
    id: 9001,
    run_id: 501,
    name: "checks",
    status: "queued",
    conclusion: null,
    labels: ["self-hosted", "linux", "demo-ci"],
    steps: [],
    html_url: "https://github.com/demo/app/actions/runs/501/job/9001",
  };
  return createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const path = url.pathname;
    if (
      request.method === "DELETE" &&
      path.startsWith("/repos/demo/app/actions/runners/")
    ) {
      const id = Number(path.split("/").pop());
      state.deletedRunners.push(id);
      state.runners = state.runners.filter((runner) => runner.id !== id);
      response.statusCode = 204;
      response.end();
      return;
    }
    let body = {};
    if (path === "/user") body = { login: "tester" };
    else if (path === "/user/orgs" || path === "/user/repos") body = [];
    else if (path === "/rate_limit")
      body = { rate: { limit: 5000, remaining: 4999 } };
    else if (path === "/repos/demo/app")
      body = {
        default_branch: "main",
        permissions: { push: true },
        full_name: "demo/app",
      };
    else if (path === "/repos/demo/app/actions/workflows")
      body = {
        total_count: 1,
        workflows: [{ id: 1, state: "active" }],
      };
    else if (path === "/repos/demo/app/actions/runs")
      body = { total_count: 1, workflow_runs: [activeRun] };
    else if (path === "/repos/demo/app/actions/runs/501/jobs")
      body = { total_count: 1, jobs: [activeJob] };
    else if (path === "/repos/demo/app/actions/runners/registration-token") {
      state.registrationTokenRequests++;
      body = { token: "test-registration-token" };
    } else if (path === "/repos/demo/app/actions/runners/generate-jitconfig")
      body = { encoded_jit_config: "test-jit-config" };
    else if (path === "/repos/demo/app/actions/runners")
      body = { total_count: state.runners.length, runners: state.runners };
    else {
      response.statusCode = 404;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ message: `unhandled ${path}` }));
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(body));
  });
}

function makeFakeDocker() {
  const state = {
    images: new Set(),
    containers: [],
    nextId: 1,
  };
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url, "http://docker.local");
      const send = (status, payload) => {
        response.statusCode = status;
        if (payload === undefined) {
          response.end();
          return;
        }
        response.setHeader("content-type", "application/json");
        response.end(
          typeof payload === "string" ? payload : JSON.stringify(payload),
        );
      };
      const rawBody =
        chunks.length > 0 ? Buffer.concat(chunks).toString("utf8") : "";
      const body = rawBody ? JSON.parse(rawBody) : null;
      if (request.method === "GET" && url.pathname === "/containers/json") {
        send(
          200,
          state.containers.map((container) => ({
            Id: container.id,
            Names: [`/${container.name}`],
            State: container.running ? "running" : "exited",
            Labels: container.labels,
            Created: container.created,
          })),
        );
        return;
      }
      if (request.method === "POST" && url.pathname === "/images/create") {
        const image = `${url.searchParams.get("fromImage")}:${url.searchParams.get("tag") ?? "latest"}`;
        state.images.add(image);
        send(200, '{"status":"pulled"}\n');
        return;
      }
      if (request.method === "POST" && url.pathname === "/containers/create") {
        if (!state.images.has(body.Image)) {
          send(404, { message: `No such image: ${body.Image}` });
          return;
        }
        const name =
          url.searchParams.get("name") ?? `container-${state.nextId}`;
        const container = {
          id: `ctr-${state.nextId}`,
          name,
          image: body.Image,
          env: Object.fromEntries(
            (body.Env ?? []).map((entry) => {
              const index = entry.indexOf("=");
              return [entry.slice(0, index), entry.slice(index + 1)];
            }),
          ),
          labels: body.Labels ?? {},
          hostConfig: body.HostConfig ?? {},
          running: false,
          created: state.nextId,
        };
        state.nextId++;
        state.containers.push(container);
        send(201, { Id: container.id });
        return;
      }
      const startMatch = url.pathname.match(/^\/containers\/([^/]+)\/start$/);
      if (request.method === "POST" && startMatch) {
        const container = state.containers.find(
          (entry) => entry.id === decodeURIComponent(startMatch[1]),
        );
        if (!container) {
          send(404, { message: "No such container" });
          return;
        }
        container.running = true;
        send(204);
        return;
      }
      const removeMatch = url.pathname.match(/^\/containers\/([^/]+)$/);
      if (request.method === "DELETE" && removeMatch) {
        const id = decodeURIComponent(removeMatch[1]);
        state.containers = state.containers.filter((entry) => entry.id !== id);
        send(204);
        return;
      }
      send(404, { message: `unhandled ${request.method} ${url.pathname}` });
    });
  });
  return {
    state,
    server,
    listen(socketPath) {
      return new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(socketPath, () => {
          server.off("error", rejectListen);
          resolveListen();
        });
      });
    },
    close() {
      return new Promise((resolveClose) => {
        server.closeAllConnections();
        server.close(() => resolveClose());
      });
    },
  };
}

function runScaleScript(args, env) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", rejectRun);
    child.on("close", (code) => {
      resolveRun({ code, stdout, stderr });
    });
  });
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const exited = await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    sleep(3_000).then(() => "timeout"),
  ]);
  if (exited === "timeout" && child.exitCode === null) {
    child.kill("SIGKILL");
  }
}

async function main() {
  const tempDir = await mkdtemp(join(tmpdir(), "gha-dash-autoscale-verify-"));
  const scaleOutput = join(tempDir, "scale-env.json");
  const scaleScript = join(tempDir, "scale.mjs");
  const configDir = join(tempDir, "config");
  const githubState = {
    runners: [
      {
        id: 900,
        name: "other-machine-runner",
        os: "Linux",
        status: "online",
        busy: false,
        ephemeral: false,
        version: "1",
        labels: [
          { name: "self-hosted" },
          { name: "linux" },
          { name: "demo-ci" },
          { name: "gha-dash-instance-other-machine" },
        ],
      },
    ],
    deletedRunners: [],
    registrationTokenRequests: 0,
  };
  const fakeGitHub = makeFakeGitHub(githubState);
  let fakeDocker = null;
  let server;
  try {
    await writeFile(
      scaleScript,
      "import { writeFileSync } from 'node:fs';\n" +
        "writeFileSync(process.argv[2], JSON.stringify(process.env));\n",
    );
    await mkdir(configDir, { recursive: true });
    const scaleCommand = `"${process.execPath}" "${scaleScript}" "${scaleOutput}"`;
    await writeFile(
      join(configDir, "config.json"),
      JSON.stringify(
        {
          repos: ["demo/app"],
          availableRepos: ["demo/app"],
          branches: { "demo/app": "main" },
          hiddenWorkflows: [],
          workflowDurations: {},
          refreshInterval: 3600,
          rateLimitFloor: 500,
          rateBudgetPct: 50,
          port: 3131,
          autoscale: {
            enabled: true,
            intervalSeconds: 10,
            pools: [
              {
                repo: "demo/app",
                label: "demo-ci",
                enabled: true,
                min: 0,
                max: 2,
                idleTimeoutSeconds: 60,
                scaleCommand,
              },
            ],
          },
        },
        null,
        2,
      ),
    );
    const githubPort = await listen(fakeGitHub);
    const serverPort = await freePort();
    server = spawn(process.execPath, ["dist/cli.js", "--no-open"], {
      cwd: root,
      env: {
        ...process.env,
        GH_TOKEN: "test-token",
        GITHUB_API_URL: `http://127.0.0.1:${githubPort}`,
        GHA_DASH_CONFIG_DIR: configDir,
        GHA_DASH_HOST: "127.0.0.1",
        GHA_DASH_PORT: String(serverPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let serverLog = "";
    server.stdout.on("data", (chunk) => {
      serverLog += chunk.toString();
    });
    server.stderr.on("data", (chunk) => {
      serverLog += chunk.toString();
    });
    const base = `http://127.0.0.1:${serverPort}`;
    await waitFor(
      async () => {
        try {
          const res = await fetch(`${base}/api/autoscaling`);
          return res.ok;
        } catch {
          return false;
        }
      },
      20_000,
      "gha-dash server",
    );
    const scaledEnv = await waitFor(
      async () => {
        try {
          const raw = await readFile(scaleOutput, "utf-8");
          return JSON.parse(raw);
        } catch {
          return null;
        }
      },
      20_000,
      "automatic scale-up command",
    );
    const checks = [];
    const check = (condition, message) => {
      if (!condition) throw new Error(message);
      checks.push(message);
    };
    check(
      scaledEnv.GHA_DASH_ACTION === "scale-up",
      "queued job triggers scale-up",
    );
    check(scaledEnv.GHA_DASH_TARGET === "1", "scale target is 1 runner");
    check(
      scaledEnv.GHA_DASH_REPO === "demo/app",
      "repo is passed to scale command",
    );
    check(
      scaledEnv.GHA_DASH_POOL === "demo-ci",
      "pool label is passed to scale command",
    );
    check(scaledEnv.GHA_DASH_QUEUED === "1", "queued job count is reported");
    check(
      /^[0-9a-f]{8}$/.test(scaledEnv.GHA_DASH_INSTANCE_ID ?? ""),
      "panel instance id is passed to scale command",
    );
    check(
      scaledEnv.GHA_DASH_INSTANCE_LABEL ===
        `gha-dash-instance-${scaledEnv.GHA_DASH_INSTANCE_ID}`,
      "panel instance label is passed to scale command",
    );
    const savedConfig = JSON.parse(
      await readFile(join(configDir, "config.json"), "utf-8"),
    );
    check(
      savedConfig.instanceId === scaledEnv.GHA_DASH_INSTANCE_ID,
      "panel instance id is persisted in config.json",
    );

    const statusRes = await fetch(`${base}/api/autoscaling`);
    const statusBody = await statusRes.json();
    check(statusRes.status === 200, "GET /api/autoscaling returns 200");
    check(
      statusBody.status.pools[0].lastAction === "scale-up",
      "status records the scale-up action",
    );
    check(
      statusBody.status.pools[0].lastCommandOk === true,
      "status records command success",
    );
    check(
      statusBody.status.pools[0].target === 1,
      "status reports target capacity",
    );

    const invalidRes = await fetch(`${base}/api/autoscaling`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, intervalSeconds: 5, pools: [] }),
    });
    check(invalidRes.status === 400, "invalid autoscaling config is rejected");

    const reconcileRes = await fetch(`${base}/api/autoscaling/reconcile`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const reconcileBody = await reconcileRes.json();
    check(
      reconcileRes.status === 200,
      "POST /api/autoscaling/reconcile returns 200",
    );
    check(
      reconcileBody.status.pools[0].action === "hold",
      "reconcile holds during the registration cooldown",
    );

    const scaleConfigPath = join(tempDir, "scale-pool.json");
    const dockerSocket = join(tempDir, "docker.sock");
    fakeDocker = makeFakeDocker();
    await fakeDocker.listen(dockerSocket);
    await writeFile(
      scaleConfigPath,
      JSON.stringify(
        {
          runnerImage: "example/runner:1",
          registration: "token",
          runnerEnv: {
            REPO_URL: "{{repoUrl}}",
            RUNNER_TOKEN: "{{token}}",
            RUNNER_NAME: "{{runnerName}}",
            RUNNER_LABELS: "{{labels}}",
          },
          hostConfig: {
            Binds: ["/var/run/docker.sock:/var/run/docker.sock"],
          },
          runnerWorkdir: "/gha-work",
          hostNetwork: true,
          gitMirror: {
            repos: ["demo/app"],
            volume: "gha-git-mirror",
            mountPath: "/git-mirror",
          },
        },
        null,
        2,
      ),
    );
    const scaleEnv = {
      GH_TOKEN: "test-token",
      GITHUB_API_URL: `http://127.0.0.1:${githubPort}`,
      GITHUB_SERVER_URL: "https://github.com",
      GHA_DASH_REPO: "demo/app",
      GHA_DASH_POOL: "wechat-push-deploy",
      GHA_DASH_DOCKER_SOCKET: dockerSocket,
      GHA_DASH_INSTANCE_ID: "verify-machine",
    };
    const ownInstanceLabel = {
      name: "gha-dash-instance-verify-machine",
    };
    const foreignRunners = [
      {
        id: 201,
        name: "foreign-runner-1",
        status: "online",
        busy: false,
        labels: [
          { name: "self-hosted" },
          { name: "wechat-push-deploy" },
          { name: "gha-dash-instance-other" },
        ],
      },
      {
        id: 202,
        name: "foreign-runner-2",
        status: "online",
        busy: false,
        labels: [
          { name: "self-hosted" },
          { name: "wechat-push-deploy" },
          { name: "gha-dash-instance-other" },
        ],
      },
    ];
    githubState.runners = foreignRunners.map((runner) => ({
      ...runner,
      labels: [...runner.labels],
    }));
    const runScale = async (action, target) => {
      const result = await runScaleScript(
        ["dist/scale-pool.js", "--config", scaleConfigPath],
        {
          ...scaleEnv,
          GHA_DASH_ACTION: action,
          GHA_DASH_TARGET: String(target),
        },
      );
      if (result.code !== 0) {
        throw new Error(
          `scale-pool ${action} failed: ${result.stderr || result.stdout}`,
        );
      }
      return JSON.parse(result.stdout.trim());
    };

    const up = await runScale("scale-up", 2);
    check(
      up.action === "scale-up" && up.target === 2,
      "bundled scale script reports scale-up target",
    );
    check(
      up.online === 0 && up.started.length === 2,
      "bundled scale script ignores runners owned by other machines",
    );
    check(
      fakeDocker.state.images.has("example/runner:1"),
      "bundled scale script pulls a missing runner image",
    );
    check(
      githubState.registrationTokenRequests === 1,
      "bundled scale script requests one registration token",
    );
    check(
      fakeDocker.state.containers.length === 2 &&
        fakeDocker.state.containers.every((entry) => entry.running),
      "bundled scale script starts the requested runner containers",
    );
    check(
      fakeDocker.state.containers.every(
        (entry) =>
          entry.labels["gha-dash.pool"] === "wechat-push-deploy" &&
          entry.labels["gha-dash.repo"] === "demo/app",
      ),
      "bundled scale script labels containers with repo and pool",
    );
    check(
      fakeDocker.state.containers.every(
        (entry) =>
          entry.env.REPO_URL === "https://github.com/demo/app" &&
          entry.env.RUNNER_TOKEN === "test-registration-token" &&
          entry.env.RUNNER_LABELS ===
            "wechat-push-deploy,docker-jobs,gha-dash-instance-verify-machine",
      ),
      "bundled scale script renders runner registration environment",
    );
    check(
      fakeDocker.state.containers.every(
        (entry) =>
          entry.env.RUNNER_WORKDIR ===
            `/gha-work/${entry.labels["gha-dash.runner"]}` &&
          entry.env.GIT_CONFIG_COUNT === "2" &&
          entry.env.GIT_CONFIG_KEY_0 ===
            "url.file:///git-mirror/demo__app.git.insteadOf" &&
          entry.env.GIT_CONFIG_VALUE_0 === "https://github.com/demo/app" &&
          entry.env.GIT_CONFIG_KEY_1 ===
            "url.file:///git-mirror/demo__app.git.insteadOf" &&
          entry.env.GIT_CONFIG_VALUE_1 === "https://github.com/demo/app.git",
      ),
      "bundled scale script renders runner cache and workdir environment",
    );
    check(
      fakeDocker.state.containers.every((entry) => {
        const binds = entry.hostConfig.Binds ?? [];
        return (
          entry.hostConfig.NetworkMode === "host" &&
          binds.includes("/var/run/docker.sock:/var/run/docker.sock") &&
          binds.includes("/gha-work:/gha-work") &&
          binds.includes("gha-git-mirror:/git-mirror:ro")
        );
      }),
      "bundled scale script applies shared workdir, mirror volume and host network",
    );
    check(
      new Set(fakeDocker.state.containers.map((entry) => entry.name)).size ===
        2,
      "bundled scale script creates unique runner names",
    );

    const [busyContainer, idleContainer] = fakeDocker.state.containers;
    const poolLabels = [
      { name: "self-hosted" },
      { name: "wechat-push-deploy" },
      ownInstanceLabel,
    ];
    githubState.runners = [
      ...foreignRunners.map((runner) => ({
        ...runner,
        labels: [...runner.labels],
      })),
      {
        id: 101,
        name: busyContainer.labels["gha-dash.runner"],
        status: "online",
        busy: true,
        labels: poolLabels,
      },
      {
        id: 102,
        name: idleContainer.labels["gha-dash.runner"],
        status: "online",
        busy: false,
        labels: poolLabels,
      },
    ];
    const down = await runScale("scale-down", 1);
    check(
      down.removed.length === 1,
      "bundled scale script removes one idle container",
    );
    check(
      fakeDocker.state.containers.length === 1 &&
        fakeDocker.state.containers[0].id === busyContainer.id,
      "bundled scale script keeps the busy runner container",
    );
    check(
      githubState.deletedRunners.includes(102),
      "bundled scale script deletes the removed runner registration",
    );
    check(
      !githubState.deletedRunners.includes(201) &&
        !githubState.deletedRunners.includes(202),
      "bundled scale script keeps other machines' runners",
    );

    busyContainer.running = false;
    githubState.runners = [
      ...foreignRunners.map((runner) => ({
        ...runner,
        labels: [...runner.labels],
      })),
      {
        id: 101,
        name: busyContainer.labels["gha-dash.runner"],
        status: "offline",
        busy: false,
        labels: poolLabels,
      },
    ];
    fakeDocker.state.containers.push(
      {
        id: "ctr-orphan",
        name: "orphan-runner",
        image: "example/runner:1",
        env: {},
        labels: {
          "gha-dash.pool": "wechat-push-deploy",
          "gha-dash.repo": "demo/app",
          "gha-dash.runner": "orphan-runner",
        },
        hostConfig: {},
        running: true,
        created: 99,
      },
      {
        id: "ctr-foreign",
        name: "foreign-runner",
        image: "example/runner:1",
        env: {},
        labels: {
          "gha-dash.pool": "other-pool",
          "gha-dash.repo": "demo/app",
        },
        hostConfig: {},
        running: false,
        created: 100,
      },
    );
    const pruned = await runScale("prune", 1);
    check(
      pruned.removed.length === 2 && pruned.prunedRunners === 1,
      "bundled scale script prunes offline runners and stale containers",
    );
    check(
      fakeDocker.state.containers.length === 1 &&
        fakeDocker.state.containers[0].id === "ctr-foreign",
      "bundled scale script leaves other pools untouched",
    );
    check(
      githubState.deletedRunners.includes(101),
      "bundled scale script deletes the offline runner registration",
    );
    check(
      !githubState.deletedRunners.includes(201) &&
        !githubState.deletedRunners.includes(202),
      "bundled scale script leaves other machines' registrations",
    );

    console.log(
      JSON.stringify({
        ok: true,
        checks,
        serverPort,
      }),
    );
  } catch (err) {
    console.error(`autoscaling verification failed: ${err.message}`);
    if (server && server.exitCode === null) await stopServer(server);
    throw err;
  } finally {
    if (server) await stopServer(server);
    if (fakeDocker) await fakeDocker.close();
    await new Promise((resolveClose) => fakeGitHub.close(resolveClose));
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
