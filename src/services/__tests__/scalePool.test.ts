import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRunnerName,
  createDockerClient,
  createGitHubClient,
  parseScalePoolConfigFile,
  parseScalePoolInvocation,
  reconcilePoolScale,
  renderRunnerEnv,
  resolveScalePoolSettings,
  sanitizeRunnerSegment,
  splitImageReference,
  templateUsesPlaceholder,
  type CreateContainerRequest,
  type DockerClient,
  type GitHubClient,
  type PoolContainer,
  type PoolRunner,
  type ScalePoolSettings,
} from "../scalePool.js";

class FakeGitHub implements GitHubClient {
  runners: PoolRunner[] = [];
  registrationToken = "fake-runner-token";
  jitConfig = "fake-jit-config";
  tokenRequests: string[] = [];
  jitRequests: Array<{
    name: string;
    labels: string[];
    runnerGroupId: number;
  }> = [];
  deleted: Array<{ repo: string; runnerId: number }> = [];
  labeled: Array<{ repo: string; runnerId: number; labels: string[] }> = [];

  async listRunners(): Promise<PoolRunner[]> {
    return this.runners.map((runner) => ({
      ...runner,
      labels: [...runner.labels],
    }));
  }

  async addLabels(
    repo: string,
    runnerId: number,
    labels: string[],
  ): Promise<void> {
    this.labeled.push({ repo, runnerId, labels: [...labels] });
    const runner = this.runners.find((entry) => entry.id === runnerId);
    if (runner) {
      for (const label of labels) {
        if (!runner.labels.includes(label)) runner.labels.push(label);
      }
    }
  }

  async createRegistrationToken(repo: string): Promise<string> {
    this.tokenRequests.push(repo);
    return this.registrationToken;
  }

  async createJitConfig(
    _repo: string,
    input: { name: string; labels: string[]; runnerGroupId: number },
  ): Promise<string> {
    this.jitRequests.push({ ...input, labels: [...input.labels] });
    return `${this.jitConfig}-${input.name}`;
  }

  async deleteRunner(repo: string, runnerId: number): Promise<void> {
    this.deleted.push({ repo, runnerId });
  }
}

class FakeDocker implements DockerClient {
  containers: PoolContainer[] = [];
  created: CreateContainerRequest[] = [];
  started: string[] = [];
  removed: string[] = [];
  pulled: string[] = [];
  nextId = 1;

  async listContainers(): Promise<PoolContainer[]> {
    return this.containers.map((container) => ({
      ...container,
      labels: { ...container.labels },
    }));
  }

  async pullImage(image: string): Promise<void> {
    this.pulled.push(image);
  }

  async createContainer(input: CreateContainerRequest): Promise<string> {
    this.created.push({
      ...input,
      env: { ...input.env },
      labels: { ...input.labels },
    });
    const id = `container-${this.nextId++}`;
    this.containers.push({
      id,
      name: input.name,
      running: false,
      labels: { ...input.labels },
      created: this.nextId,
    });
    return id;
  }

  async startContainer(containerId: string): Promise<void> {
    const container = this.containers.find((item) => item.id === containerId);
    if (container) container.running = true;
    this.started.push(containerId);
  }

  async removeContainer(containerId: string): Promise<void> {
    this.removed.push(containerId);
    this.containers = this.containers.filter((item) => item.id !== containerId);
  }
}

function settings(
  overrides: Partial<ScalePoolSettings> = {},
): ScalePoolSettings {
  return {
    runnerImage: "example/runner:1",
    registration: "token",
    runnerNamePrefix: "gha-runner",
    labels: ["demo-ci"],
    instanceId: "",
    runnerEnv: {
      REPO_URL: "{{repoUrl}}",
      RUNNER_TOKEN: "{{token}}",
      RUNNER_NAME: "{{runnerName}}",
      RUNNER_LABELS: "{{labels}}",
    },
    hostConfig: {},
    dockerSocket: "unused.sock",
    githubApiUrl: "https://api.github.com",
    githubServerUrl: "https://github.com",
    runnerGroupId: 1,
    ...overrides,
  };
}

function poolRunner(
  id: number,
  name: string,
  overrides: Partial<PoolRunner> = {},
): PoolRunner {
  return {
    id,
    name,
    status: "online",
    busy: false,
    labels: ["self-hosted", "demo-ci"],
    ...overrides,
  };
}

function poolContainer(
  id: string,
  runnerName: string,
  overrides: Partial<PoolContainer> = {},
): PoolContainer {
  return {
    id,
    name: runnerName,
    running: true,
    created: 100,
    labels: {
      "gha-dash.pool": "demo-ci",
      "gha-dash.repo": "demo/app",
      "gha-dash.runner": runnerName,
    },
    ...overrides,
  };
}

function baseInput(github: FakeGitHub, docker: FakeDocker) {
  return {
    repo: "demo/app",
    pool: "demo-ci",
    target: 1,
    settings: settings(),
    github,
    docker,
    nowMs: 1_800_000_000_000,
  };
}

function listenHttp(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        reject(new Error("No server address"));
        return;
      }
      resolve(address.port);
    });
  });
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(toBuffer(chunk)));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function toBuffer(chunk: Buffer | string): Buffer {
  return typeof chunk === "string" ? Buffer.from(chunk) : chunk;
}

describe("parseScalePoolInvocation", () => {
  it("parses the panel protocol environment", () => {
    expect(
      parseScalePoolInvocation({
        GHA_DASH_REPO: "demo/app",
        GHA_DASH_POOL: "demo-ci",
        GHA_DASH_ACTION: "scale-up",
        GHA_DASH_TARGET: "2",
      }),
    ).toEqual({
      repo: "demo/app",
      pool: "demo-ci",
      action: "scale-up",
      target: 2,
    });
  });

  it("rejects invalid protocol values", () => {
    const valid = {
      GHA_DASH_REPO: "demo/app",
      GHA_DASH_POOL: "demo-ci",
      GHA_DASH_ACTION: "scale-up",
      GHA_DASH_TARGET: "2",
    };
    expect(() =>
      parseScalePoolInvocation({ ...valid, GHA_DASH_REPO: "demo" }),
    ).toThrow("owner/repo");
    expect(() =>
      parseScalePoolInvocation({ ...valid, GHA_DASH_POOL: "  " }),
    ).toThrow("GHA_DASH_POOL");
    expect(() =>
      parseScalePoolInvocation({ ...valid, GHA_DASH_ACTION: "restart" }),
    ).toThrow("GHA_DASH_ACTION");
    expect(() =>
      parseScalePoolInvocation({ ...valid, GHA_DASH_TARGET: "-1" }),
    ).toThrow("GHA_DASH_TARGET");
    expect(() =>
      parseScalePoolInvocation({ ...valid, GHA_DASH_TARGET: "1001" }),
    ).toThrow("GHA_DASH_TARGET");
  });
});

describe("scale pool configuration", () => {
  it("parses defaults and pool overrides", () => {
    const parsed = parseScalePoolConfigFile({
      runnerImage: "example/runner:2",
      labels: ["ci", "CI", "linux"],
      hostConfig: { Binds: ["/var/run/docker.sock:/var/run/docker.sock"] },
      pools: {
        "demo-ci": {
          runnerImage: "example/runner:3",
          hostConfig: { Memory: 1024 },
          runnerEnv: { RUNNER_NAME: "{{runnerName}}" },
        },
      },
    });
    expect(parsed.defaults.runnerImage).toBe("example/runner:2");
    expect(parsed.defaults.labels).toEqual(["ci", "linux"]);
    expect(parsed.pools["demo-ci"]?.runnerImage).toBe("example/runner:3");
    expect(parsed.pools["demo-ci"]?.hostConfig).toEqual({ Memory: 1024 });
  });

  it("rejects unsupported or malformed config", () => {
    expect(() => parseScalePoolConfigFile(null)).toThrow("JSON object");
    expect(() => parseScalePoolConfigFile({ unknown: true })).toThrow(
      "not a supported option",
    );
    expect(() => parseScalePoolConfigFile({ registration: "pat" })).toThrow(
      "token or jit",
    );
    expect(() => parseScalePoolConfigFile({ runnerImage: " " })).toThrow(
      "must not be empty",
    );
    expect(() => parseScalePoolConfigFile({ labels: ["ci", 3] })).toThrow(
      "array of strings",
    );
    expect(() =>
      parseScalePoolConfigFile({ pools: { "demo-ci": [] } }),
    ).toThrow("must be an object");
    expect(() =>
      parseScalePoolConfigFile({ runnerNamePrefix: "bad prefix" }),
    ).toThrow("letters, digits");
  });

  it("resolves defaults, pool overrides and environment overrides", () => {
    const file = parseScalePoolConfigFile({
      runnerImage: "example/base:1",
      runnerNamePrefix: "base-runner",
      labels: ["linux"],
      runnerEnv: {
        REPO_URL: "{{repoUrl}}",
        RUNNER_TOKEN: "{{token}}",
        RUNNER_NAME: "{{runnerName}}",
      },
      hostConfig: {
        Binds: ["/var/run/docker.sock:/var/run/docker.sock"],
        Memory: 1024,
      },
      pools: {
        "DEMO-CI": {
          runnerImage: "example/pool:2",
          labels: ["demo-ci", "gpu"],
          hostConfig: { Memory: 2048 },
        },
      },
    });
    const resolved = resolveScalePoolSettings({
      env: {
        GHA_DASH_RUNNER_IMAGE: "example/env:3",
        GHA_DASH_RUNNER_LABELS: "extra, demo-ci",
        GHA_DASH_RUNNER_ENV: JSON.stringify({ EXTRA: "1" }),
        GHA_DASH_RUNNER_HOST_CONFIG: JSON.stringify({ NanoCpus: 500 }),
        GHA_DASH_RUNNER_REGISTRATION: "jit",
        GHA_DASH_RUNNER_GROUP_ID: "4",
        GHA_DASH_DOCKER_SOCKET: "/tmp/custom.sock",
        GITHUB_API_URL: "http://127.0.0.1:9000/api/v3/",
        GITHUB_SERVER_URL: "https://ghe.example",
      },
      platform: "linux",
      pool: "demo-ci",
      file,
    });
    expect(resolved.runnerImage).toBe("example/env:3");
    expect(resolved.registration).toBe("jit");
    expect(resolved.runnerNamePrefix).toBe("base-runner");
    expect(resolved.labels).toEqual(["extra", "demo-ci"]);
    expect(resolved.runnerEnv).toEqual({
      REPO_URL: "{{repoUrl}}",
      RUNNER_TOKEN: "{{token}}",
      RUNNER_NAME: "{{runnerName}}",
      EXTRA: "1",
    });
    expect(resolved.hostConfig).toEqual({
      Binds: ["/var/run/docker.sock:/var/run/docker.sock"],
      Memory: 2048,
      NanoCpus: 500,
    });
    expect(resolved.dockerSocket).toBe("/tmp/custom.sock");
    expect(resolved.githubApiUrl).toBe("http://127.0.0.1:9000/api/v3");
    expect(resolved.githubServerUrl).toBe("https://ghe.example");
    expect(resolved.runnerGroupId).toBe(4);
    expect(resolved.instanceId).toBe("");
  });

  it("derives runner cache and containerized runner settings", () => {
    const file = parseScalePoolConfigFile({
      labels: ["linux"],
      runnerEnv: {
        REPO_URL: "{{repoUrl}}",
        RUNNER_TOKEN: "{{token}}",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.extraHeader",
        GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic test",
      },
      hostConfig: {
        Binds: ["/var/run/docker.sock:/var/run/docker.sock"],
      },
      runnerWorkdir: "/gha-work/",
      hostNetwork: true,
      gitMirror: {
        repos: ["owner/repo", "owner/tools"],
        volume: "mirror-vol",
        mountPath: "/mirror/",
      },
    });
    const resolved = resolveScalePoolSettings({
      env: { GITHUB_SERVER_URL: "https://ghe.example" },
      platform: "linux",
      pool: "demo-ci",
      file,
    });
    expect(resolved.labels).toEqual(["linux", "demo-ci", "docker-jobs"]);
    expect(resolved.hostConfig).toEqual({
      Binds: [
        "/var/run/docker.sock:/var/run/docker.sock",
        "/gha-work:/gha-work",
        "mirror-vol:/mirror:ro",
      ],
      NetworkMode: "host",
    });
    expect(resolved.runnerEnv).toEqual({
      REPO_URL: "{{repoUrl}}",
      RUNNER_TOKEN: "{{token}}",
      GIT_CONFIG_COUNT: "5",
      GIT_CONFIG_KEY_0: "http.extraHeader",
      GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic test",
      RUNNER_WORKDIR: "/gha-work/{{runnerName}}",
      GIT_CONFIG_KEY_1: "url.file:///mirror/owner__repo.git.insteadOf",
      GIT_CONFIG_VALUE_1: "https://ghe.example/owner/repo",
      GIT_CONFIG_KEY_2: "url.file:///mirror/owner__repo.git.insteadOf",
      GIT_CONFIG_VALUE_2: "https://ghe.example/owner/repo.git",
      GIT_CONFIG_KEY_3: "url.file:///mirror/owner__tools.git.insteadOf",
      GIT_CONFIG_VALUE_3: "https://ghe.example/owner/tools",
      GIT_CONFIG_KEY_4: "url.file:///mirror/owner__tools.git.insteadOf",
      GIT_CONFIG_VALUE_4: "https://ghe.example/owner/tools.git",
    });
  });

  it("defaults git mirror paths and reads feature environment overrides", () => {
    const file = parseScalePoolConfigFile({
      runnerEnv: {
        REPO_URL: "{{repoUrl}}",
        RUNNER_TOKEN: "{{token}}",
      },
      gitMirror: { repos: ["demo/app"] },
    });
    const resolved = resolveScalePoolSettings({
      env: {
        GHA_DASH_RUNNER_WORKDIR: "/srv/work",
        GHA_DASH_HOST_NETWORK: "true",
        GHA_DASH_GIT_MIRROR: JSON.stringify({
          repos: ["demo/app", "team/repo"],
          volume: "env-mirror",
        }),
      },
      platform: "linux",
      pool: "demo-ci",
      file,
    });
    expect(resolved.runnerEnv.RUNNER_WORKDIR).toBe("/srv/work/{{runnerName}}");
    expect(resolved.runnerEnv.GIT_CONFIG_COUNT).toBe("4");
    expect(resolved.runnerEnv.GIT_CONFIG_KEY_0).toBe(
      "url.file:///git-mirror/demo__app.git.insteadOf",
    );
    expect(resolved.runnerEnv.GIT_CONFIG_VALUE_0).toBe(
      "https://github.com/demo/app",
    );
    expect(resolved.hostConfig).toEqual({
      Binds: ["/srv/work:/srv/work", "env-mirror:/git-mirror:ro"],
      NetworkMode: "host",
    });
    expect(resolved.labels).toContain("docker-jobs");
    const plain = resolveScalePoolSettings({
      env: {
        GHA_DASH_RUNNER_WORKDIR: "/srv/work",
        GHA_DASH_HOST_NETWORK: "false",
      },
      platform: "linux",
      pool: "demo-ci",
    });
    expect(plain.labels).toEqual(["demo-ci", "docker-jobs"]);
    expect(plain.hostConfig).toEqual({ Binds: ["/srv/work:/srv/work"] });
  });

  it("rejects invalid runner feature configuration", () => {
    expect(() =>
      parseScalePoolConfigFile({ runnerWorkdir: "gha-work" }),
    ).toThrow("absolute POSIX path");
    expect(() =>
      parseScalePoolConfigFile({ runnerWorkdir: "/gha-work/../x" }),
    ).toThrow("absolute POSIX path");
    expect(() => parseScalePoolConfigFile({ hostNetwork: "yes" })).toThrow(
      "boolean",
    );
    expect(() =>
      parseScalePoolConfigFile({ gitMirror: { repos: [] } }),
    ).toThrow("at least one");
    expect(() =>
      parseScalePoolConfigFile({ gitMirror: { repos: ["demo"] } }),
    ).toThrow("owner/repo");
    expect(() =>
      parseScalePoolConfigFile({ gitMirror: { repos: ["demo/app.git"] } }),
    ).toThrow("must not end with .git");
    expect(() =>
      parseScalePoolConfigFile({
        gitMirror: { repos: ["demo/app"], extra: 1 },
      }),
    ).toThrow("not a supported option");
    expect(() =>
      parseScalePoolConfigFile({
        gitMirror: { repos: ["demo/app"], volume: "bad volume" },
      }),
    ).toThrow("letters, digits");
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_HOST_NETWORK: "yes" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("true or false");
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_RUNNER_WORKDIR: "relative" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("absolute POSIX path");
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_GIT_MIRROR: "[]" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("JSON object");
    expect(() =>
      resolveScalePoolSettings({
        env: {},
        platform: "linux",
        pool: "demo-ci",
        file: parseScalePoolConfigFile({
          hostNetwork: true,
          hostConfig: { NetworkMode: "bridge" },
        }),
      }),
    ).toThrow("must be host");
    expect(() =>
      resolveScalePoolSettings({
        env: {},
        platform: "linux",
        pool: "demo-ci",
        file: parseScalePoolConfigFile({
          runnerWorkdir: "/gha-work",
          hostConfig: { Binds: "/x:/x" },
        }),
      }),
    ).toThrow("array of strings");
    expect(() =>
      resolveScalePoolSettings({
        env: {},
        platform: "linux",
        pool: "demo-ci",
        file: parseScalePoolConfigFile({
          gitMirror: { repos: ["demo/app"] },
          runnerEnv: { REPO_URL: "{{repoUrl}}", GIT_CONFIG_COUNT: "x" },
        }),
      }),
    ).toThrow("non-negative integer");
  });

  it("adds the panel instance label when GHA_DASH_INSTANCE_ID is set", () => {
    const resolved = resolveScalePoolSettings({
      env: { GHA_DASH_INSTANCE_ID: "Machine-A" },
      platform: "linux",
      pool: "demo-ci",
    });
    expect(resolved.instanceId).toBe("Machine-A");
    expect(resolved.labels).toEqual(["demo-ci", "gha-dash-instance-machine-a"]);
    expect(resolved.labels).not.toContain("Machine-A");
  });

  it("uses platform defaults and docker host sockets", () => {
    expect(
      resolveScalePoolSettings({
        env: {},
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toMatchObject({
      runnerImage: "myoung34/github-runner:latest",
      dockerSocket: "/var/run/docker.sock",
      labels: ["demo-ci"],
      registration: "token",
    });
    expect(
      resolveScalePoolSettings({
        env: {},
        platform: "win32",
        pool: "demo-ci",
      }).dockerSocket,
    ).toBe("\\\\.\\pipe\\docker_engine");
    expect(
      resolveScalePoolSettings({
        env: { DOCKER_HOST: "unix:///run/docker.sock" },
        platform: "linux",
        pool: "demo-ci",
      }).dockerSocket,
    ).toBe("/run/docker.sock");
    expect(
      resolveScalePoolSettings({
        env: { DOCKER_HOST: "npipe:////./pipe/docker_engine" },
        platform: "win32",
        pool: "demo-ci",
      }).dockerSocket,
    ).toBe("\\\\.\\pipe\\docker_engine");
    expect(() =>
      resolveScalePoolSettings({
        env: { DOCKER_HOST: "tcp://127.0.0.1:2375" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("unix:// or npipe://");
  });

  it("rejects invalid environment overrides", () => {
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_RUNNER_ENV: "[1]" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("JSON object");
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_RUNNER_ENV: "{" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("valid JSON");
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_RUNNER_REGISTRATION: "none" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("token or jit");
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_RUNNER_GROUP_ID: "0" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("positive integer");
    expect(() =>
      resolveScalePoolSettings({
        env: { GHA_DASH_INSTANCE_ID: "bad instance!" },
        platform: "linux",
        pool: "demo-ci",
      }),
    ).toThrow("GHA_DASH_INSTANCE_ID");
  });
});

describe("runner environment rendering", () => {
  it("replaces known placeholders", () => {
    expect(
      renderRunnerEnv(
        {
          REPO_URL: "{{ repoUrl }}",
          TOKEN: "{{token}}",
          NAME: "{{runnerName}}",
          LABELS: "{{labels}}",
          JIT: "{{jitConfig}}",
          EMPTY: "{{pool}}{{repo}}",
        },
        {
          repo: "demo/app",
          repoUrl: "https://github.com/demo/app",
          pool: "demo-ci",
          runnerName: "gha-runner-1",
          labels: "demo-ci,linux",
          token: "reg-token",
          jitConfig: "jit-config",
        },
      ),
    ).toEqual({
      REPO_URL: "https://github.com/demo/app",
      TOKEN: "reg-token",
      NAME: "gha-runner-1",
      LABELS: "demo-ci,linux",
      JIT: "jit-config",
      EMPTY: "demo-cidemo/app",
    });
  });

  it("rejects unknown placeholders and detects template usage", () => {
    expect(() => renderRunnerEnv({ BAD: "{{nope}}" }, { token: "x" })).toThrow(
      "Unknown placeholder",
    );
    expect(
      templateUsesPlaceholder({ BAD: "{{ jitConfig }}" }, "jitConfig"),
    ).toBe(true);
    expect(templateUsesPlaceholder({ OK: "{{token}}" }, "jitConfig")).toBe(
      false,
    );
  });

  it("builds unique runner names within the GitHub limit", () => {
    const used = new Set<string>();
    const first = buildRunnerName(
      "gha-runner",
      "wechat-push-deploy",
      1000,
      0,
      used,
    );
    const second = buildRunnerName(
      "gha-runner",
      "wechat-push-deploy",
      1000,
      1,
      used,
    );
    expect(first).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(first.startsWith("gha-runner-wechat-push-deploy-")).toBe(true);
    expect(sanitizeRunnerSegment(" a/b c ")).toBe("a-b-c");
  });
});

describe("reconcilePoolScale", () => {
  it("starts the missing runners with a registration token", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-up",
      target: 2,
    });
    expect(result).toMatchObject({
      action: "scale-up",
      target: 2,
      online: 0,
      started: [
        "gha-runner-demo-ci-mywpiww0-0",
        "gha-runner-demo-ci-mywpiww0-1",
      ],
      removed: [],
    });
    expect(github.tokenRequests).toEqual(["demo/app"]);
    expect(docker.created).toHaveLength(2);
    expect(docker.started).toEqual(["container-1", "container-2"]);
    expect(docker.created[0]?.image).toBe("example/runner:1");
    expect(docker.created[0]?.env).toMatchObject({
      REPO_URL: "https://github.com/demo/app",
      RUNNER_TOKEN: "fake-runner-token",
      RUNNER_NAME: "gha-runner-demo-ci-mywpiww0-0",
      RUNNER_LABELS: "demo-ci",
    });
    expect(docker.created[0]?.labels).toEqual({
      "gha-dash.pool": "demo-ci",
      "gha-dash.repo": "demo/app",
      "gha-dash.runner": "gha-runner-demo-ci-mywpiww0-0",
    });
  });

  it("does not start runners when online capacity already reaches target", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [
      poolRunner(1, "win-docker-wechat-push-deploy"),
      poolRunner(2, "runner-2", { busy: true }),
    ];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-up",
      target: 2,
    });
    expect(result).toMatchObject({ online: 2, started: [] });
    expect(docker.created).toEqual([]);
    expect(github.tokenRequests).toEqual([]);
  });

  it("ignores pool runners registered by other machine instances", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [
      poolRunner(1, "machine-b-runner-1", {
        labels: ["self-hosted", "demo-ci", "gha-dash-instance-machine-b"],
      }),
      poolRunner(2, "machine-b-runner-2", {
        labels: ["self-hosted", "demo-ci", "gha-dash-instance-machine-b"],
      }),
    ];
    const instanceSettings = settings({
      instanceId: "machine-a",
      labels: ["demo-ci", "gha-dash-instance-machine-a"],
    });
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-up",
      target: 2,
      settings: instanceSettings,
    });
    expect(result).toMatchObject({ online: 0, target: 2 });
    expect(result.started).toHaveLength(2);
    expect(docker.created).toHaveLength(2);
    expect(docker.created[0]?.env.RUNNER_LABELS).toBe(
      "demo-ci,gha-dash-instance-machine-a",
    );
    expect(github.labeled).toEqual([]);
  });

  it("adopts local unlabeled runners for this machine instance", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [poolRunner(5, "legacy-runner")];
    docker.containers = [poolContainer("legacy-container", "legacy-runner")];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-up",
      target: 1,
      settings: settings({
        instanceId: "machine-a",
        labels: ["demo-ci", "gha-dash-instance-machine-a"],
      }),
    });
    expect(github.labeled).toEqual([
      {
        repo: "demo/app",
        runnerId: 5,
        labels: ["gha-dash-instance-machine-a"],
      },
    ]);
    expect(result).toMatchObject({ online: 1, started: [] });
    expect(docker.created).toEqual([]);
    expect(docker.containers.map((entry) => entry.id)).toEqual([
      "legacy-container",
    ]);
  });

  it("leaves another instance's local runner containers untouched", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [
      poolRunner(6, "other-instance-runner", {
        labels: ["self-hosted", "demo-ci", "gha-dash-instance-machine-b"],
      }),
    ];
    docker.containers = [
      poolContainer("other-container", "other-instance-runner"),
    ];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "prune",
      target: 0,
      settings: settings({
        instanceId: "machine-a",
        labels: ["demo-ci", "gha-dash-instance-machine-a"],
      }),
    });
    expect(result.removed).toEqual([]);
    expect(result.prunedRunners).toBe(0);
    expect(docker.removed).toEqual([]);
    expect(github.deleted).toEqual([]);
  });

  it("uses JIT configs when registration is jit", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-up",
      target: 2,
      settings: settings({
        registration: "jit",
        runnerEnv: {
          JIT: "{{jitConfig}}",
          LABELS: "{{labels}}",
        },
      }),
    });
    expect(result.started).toHaveLength(2);
    expect(github.tokenRequests).toEqual([]);
    expect(github.jitRequests).toEqual([
      {
        name: "gha-runner-demo-ci-mywpiww0-0",
        labels: ["demo-ci"],
        runnerGroupId: 1,
      },
      {
        name: "gha-runner-demo-ci-mywpiww0-1",
        labels: ["demo-ci"],
        runnerGroupId: 1,
      },
    ]);
    expect(docker.created[0]?.env.JIT).toBe(
      "fake-jit-config-gha-runner-demo-ci-mywpiww0-0",
    );
  });

  it("requires the matching registration placeholder", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    await expect(
      reconcilePoolScale({
        ...baseInput(github, docker),
        action: "scale-up",
        settings: settings({ runnerEnv: { JIT: "{{jitConfig}}" } }),
      }),
    ).rejects.toThrow("{{token}}");
    await expect(
      reconcilePoolScale({
        ...baseInput(github, docker),
        action: "scale-up",
        settings: settings({
          registration: "jit",
          runnerEnv: { TOKEN: "{{token}}" },
        }),
      }),
    ).rejects.toThrow("{{jitConfig}}");
    expect(docker.created).toEqual([]);
  });

  it("removes stopped and unregistered containers before scaling up", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [poolRunner(1, "runner-online")];
    docker.containers = [
      poolContainer("keepered", "runner-online"),
      poolContainer("stopped", "runner-old", { running: false }),
      poolContainer("orphan", "runner-gone"),
    ];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-up",
      target: 2,
    });
    expect(docker.removed.sort()).toEqual(["orphan", "stopped"]);
    expect(result.removed.sort()).toEqual(["runner-gone", "runner-old"]);
    expect(result.started).toHaveLength(1);
    expect(docker.containers.map((item) => item.id)).toContain("keepered");
  });

  it("scales down idle local containers and removes their registrations", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [
      poolRunner(1, "runner-busy", { busy: true }),
      poolRunner(2, "runner-old-idle"),
      poolRunner(3, "runner-new-idle"),
      poolRunner(4, "runner-other-pool", {
        labels: ["self-hosted", "other-pool"],
      }),
    ];
    docker.containers = [
      poolContainer("busy-container", "runner-busy", {
        labels: { "gha-dash.pool": "demo-ci" },
      }),
      poolContainer("old-container", "runner-old-idle", { created: 10 }),
      poolContainer("new-container", "runner-new-idle", { created: 20 }),
      poolContainer("foreign", "runner-other-pool", {
        labels: { "gha-dash.pool": "other-pool" },
      }),
    ];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-down",
      target: 1,
    });
    expect(result.online).toBe(3);
    expect(result.removed).toEqual(["runner-new-idle", "runner-old-idle"]);
    expect(docker.removed).toEqual(["new-container", "old-container"]);
    expect(github.deleted).toEqual([
      { repo: "demo/app", runnerId: 3 },
      { repo: "demo/app", runnerId: 2 },
    ]);
    expect(docker.containers.map((item) => item.id)).toContain(
      "busy-container",
    );
    expect(docker.containers.map((item) => item.id)).toContain("foreign");
  });

  it("adopts unlabeled containers whose name matches the runner", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [poolRunner(11, "win-docker-wechat-push-deploy")];
    docker.containers = [
      {
        id: "adopted",
        name: "win-docker-wechat-push-deploy",
        running: true,
        labels: {},
        created: 5,
      },
    ];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-down",
      target: 0,
    });
    expect(result.removed).toEqual(["win-docker-wechat-push-deploy"]);
    expect(github.deleted).toEqual([{ repo: "demo/app", runnerId: 11 }]);
  });

  it("fails scale-down before changing anything when idle runners lack containers", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [
      poolRunner(1, "local-idle"),
      poolRunner(2, "remote-idle"),
    ];
    docker.containers = [
      poolContainer("local", "local-idle", {
        labels: { "gha-dash.pool": "demo-ci" },
      }),
    ];
    await expect(
      reconcilePoolScale({
        ...baseInput(github, docker),
        action: "scale-down",
        target: 0,
      }),
    ).rejects.toThrow("only 1 have a running local container");
    expect(docker.removed).toEqual([]);
    expect(github.deleted).toEqual([]);
  });

  it("holds when target is already reached", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [poolRunner(1, "runner-1")];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "scale-down",
      target: 1,
    });
    expect(result.removed).toEqual([]);
    expect(docker.removed).toEqual([]);
    expect(github.deleted).toEqual([]);
  });

  it("prunes offline runners and their stopped or orphaned containers", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [
      poolRunner(1, "runner-online"),
      poolRunner(2, "runner-offline", { status: "offline" }),
      poolRunner(3, "runner-other-pool", {
        status: "offline",
        labels: ["self-hosted", "other-pool"],
      }),
    ];
    docker.containers = [
      poolContainer("online-container", "runner-online"),
      poolContainer("stopped-container", "runner-offline", { running: false }),
      poolContainer("orphan-container", "runner-unregistered"),
      poolContainer("foreign-container", "runner-other-pool", {
        labels: { "gha-dash.pool": "other-pool" },
      }),
    ];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "prune",
      target: 1,
    });
    expect(result.prunedRunners).toBe(1);
    expect(docker.removed.sort()).toEqual([
      "orphan-container",
      "stopped-container",
    ]);
    expect(github.deleted).toEqual([{ repo: "demo/app", runnerId: 2 }]);
    expect(docker.containers.map((item) => item.id).sort()).toEqual([
      "foreign-container",
      "online-container",
    ]);
  });

  it("does nothing for hold", async () => {
    const github = new FakeGitHub();
    const docker = new FakeDocker();
    github.runners = [poolRunner(1, "runner-1")];
    docker.containers = [
      poolContainer("stopped", "runner-1", { running: false }),
    ];
    const result = await reconcilePoolScale({
      ...baseInput(github, docker),
      action: "hold",
      target: 0,
    });
    expect(result).toMatchObject({
      action: "hold",
      online: 1,
      started: [],
      removed: [],
      prunedRunners: 0,
    });
    expect(docker.removed).toEqual([]);
    expect(github.deleted).toEqual([]);
  });
});

describe("splitImageReference", () => {
  it("splits tags and preserves digests", () => {
    expect(splitImageReference("myoung34/github-runner:latest")).toEqual({
      fromImage: "myoung34/github-runner",
      tag: "latest",
    });
    expect(splitImageReference("localhost:5000/runner")).toEqual({
      fromImage: "localhost:5000/runner",
      tag: "latest",
    });
    expect(splitImageReference("ghcr.io/owner/runner:1")).toEqual({
      fromImage: "ghcr.io/owner/runner",
      tag: "1",
    });
    expect(splitImageReference("ghcr.io/owner/runner@sha256:abcdef")).toEqual({
      fromImage: "ghcr.io/owner/runner@sha256:abcdef",
    });
  });
});

describe("createGitHubClient", () => {
  it("lists paginated runners and manages registration tokens and JIT configs", async () => {
    const requests: Array<{ method: string; url: string; body: string }> = [];
    const runners = (start: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: start + index,
        name: `runner-${start + index}`,
        status: "online",
        busy: false,
        labels: [{ name: "self-hosted" }, { name: "demo-ci" }],
      }));
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const body = await readBody(request);
      requests.push({
        method: request.method ?? "",
        url: `${url.pathname}${url.search}`,
        body,
      });
      if (request.headers.authorization !== "Bearer fake-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "bad token" }));
        return;
      }
      response.setHeader("content-type", "application/json");
      if (url.pathname === "/repos/demo/app/actions/runners") {
        const page = Number(url.searchParams.get("page") ?? "1");
        const items =
          page === 1 ? runners(1, 100) : page === 2 ? runners(101, 1) : [];
        response.end(JSON.stringify({ total_count: 101, runners: items }));
        return;
      }
      if (
        url.pathname === "/repos/demo/app/actions/runners/registration-token"
      ) {
        response.end(JSON.stringify({ token: "fake-registration-token" }));
        return;
      }
      if (
        url.pathname === "/repos/demo/app/actions/runners/generate-jitconfig"
      ) {
        response.end(JSON.stringify({ encoded_jit_config: "fake-jit" }));
        return;
      }
      if (
        url.pathname === "/repos/demo/app/actions/runners/3/labels" &&
        request.method === "POST"
      ) {
        response.statusCode = 200;
        response.end(
          JSON.stringify({
            total_count: 3,
            labels: [
              { id: 1, name: "self-hosted" },
              { id: 2, name: "demo-ci" },
              { id: 3, name: "gha-dash-instance-machine-a" },
            ],
          }),
        );
        return;
      }
      if (
        url.pathname === "/repos/demo/app/actions/runners/7" &&
        request.method === "DELETE"
      ) {
        response.statusCode = 404;
        response.end(JSON.stringify({ message: "Not Found" }));
        return;
      }
      if (
        url.pathname === "/repos/demo/app/actions/runners/8" &&
        request.method === "DELETE"
      ) {
        response.statusCode = 403;
        response.end(JSON.stringify({ message: "forbidden by test" }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ message: "unhandled" }));
    });
    const port = await listenHttp(server);
    try {
      const client = createGitHubClient({
        apiUrl: `http://127.0.0.1:${port}`,
        token: "fake-token",
      });
      const listed = await client.listRunners("demo/app");
      expect(listed).toHaveLength(101);
      expect(listed[100]?.name).toBe("runner-101");
      expect(await client.createRegistrationToken("demo/app")).toBe(
        "fake-registration-token",
      );
      expect(
        await client.createJitConfig("demo/app", {
          name: "new-runner",
          labels: ["demo-ci"],
          runnerGroupId: 2,
        }),
      ).toBe("fake-jit");
      await client.deleteRunner("demo/app", 7);
      await expect(client.deleteRunner("demo/app", 8)).rejects.toThrow(
        "forbidden by test",
      );
      await client.addLabels("demo/app", 3, ["gha-dash-instance-machine-a"]);
      const jitRequest = requests.find((item) =>
        item.url.endsWith("/generate-jitconfig"),
      );
      expect(JSON.parse(jitRequest?.body ?? "{}")).toEqual({
        name: "new-runner",
        runner_group_id: 2,
        labels: ["demo-ci"],
        work_folder: "_work",
      });
      const labelRequest = requests.find((item) =>
        item.url.endsWith("/runners/3/labels"),
      );
      expect(labelRequest?.method).toBe("POST");
      expect(JSON.parse(labelRequest?.body ?? "{}")).toEqual({
        labels: ["gha-dash-instance-machine-a"],
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("createDockerClient", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) await cleanup();
    }
  });

  it("drives the Docker Engine API over a local socket", async () => {
    const state = {
      pulled: false,
      requests: [] as string[],
    };
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://docker");
      state.requests.push(
        `${request.method ?? ""} ${url.pathname}${url.search}`,
      );
      const sendJson = (status: number, body: unknown) => {
        response.statusCode = status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(body));
      };
      if (request.method === "GET" && url.pathname === "/containers/json") {
        sendJson(200, [
          {
            Id: "container-1",
            Names: ["/runner-a"],
            State: "running",
            Labels: { "gha-dash.pool": "demo-ci" },
            Created: 123,
          },
        ]);
        return;
      }
      if (request.method === "POST" && url.pathname === "/containers/create") {
        if (!state.pulled) {
          sendJson(404, { message: "No such image: example/runner:1" });
          return;
        }
        sendJson(201, { Id: "container-2" });
        return;
      }
      if (request.method === "POST" && url.pathname === "/images/create") {
        state.pulled = true;
        response.statusCode = 200;
        response.end(
          `${JSON.stringify({ status: "Pulling" })}\n${JSON.stringify({ status: "Done" })}\n`,
        );
        return;
      }
      if (
        request.method === "POST" &&
        url.pathname === "/containers/container-2/start"
      ) {
        response.statusCode = 204;
        response.end();
        return;
      }
      if (
        request.method === "DELETE" &&
        url.pathname === "/containers/container-2"
      ) {
        response.statusCode = 204;
        response.end();
        return;
      }
      sendJson(404, { message: "unhandled" });
    });
    const socketPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\gha-dash-scale-${process.pid}-${randomUUID().slice(0, 8)}`
        : join(await mkdtemp(join(tmpdir(), "gha-dash-scale-")), "docker.sock");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== "win32") {
        await rm(socketPath, { force: true });
      }
    });
    const client = createDockerClient({ socketPath });
    const containers = await client.listContainers();
    expect(containers).toEqual([
      {
        id: "container-1",
        name: "runner-a",
        running: true,
        labels: { "gha-dash.pool": "demo-ci" },
        created: 123,
      },
    ]);
    const id = await client.createContainer({
      name: "runner-b",
      image: "example/runner:1",
      env: { A: "1" },
      labels: { "gha-dash.pool": "demo-ci" },
      hostConfig: { Binds: ["/a:/b"] },
    });
    expect(id).toBe("container-2");
    await client.startContainer(id);
    await client.removeContainer(id);
    expect(state.requests).toContain(
      "POST /images/create?fromImage=example%2Frunner&tag=1",
    );
    expect(state.requests).toContain("POST /containers/container-2/start");
    expect(state.requests).toContain("DELETE /containers/container-2?force=1");
  });

  it("surfaces Docker API errors", async () => {
    const server = createServer((_request, response) => {
      response.statusCode = 500;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ message: "daemon is unhappy" }));
    });
    const socketPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\gha-dash-scale-${process.pid}-${randomUUID().slice(0, 8)}`
        : join(await mkdtemp(join(tmpdir(), "gha-dash-scale-")), "docker.sock");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== "win32") {
        await rm(socketPath, { force: true });
      }
    });
    const client = createDockerClient({ socketPath });
    await expect(client.listContainers()).rejects.toThrow("daemon is unhappy");
  });
});
