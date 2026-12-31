import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const entrypoint = resolve(
  import.meta.dirname,
  "runner-no-proxy-entrypoint.sh",
);
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "runner-no-proxy-"));
  tempDirs.push(dir);
  return dir;
}

function writeExecutable(path, content) {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function makeFakeTools(dir, dohMap) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const mapFile = join(dir, "doh.json");
  writeFileSync(mapFile, JSON.stringify(dohMap));
  writeExecutable(
    join(bin, "curl"),
    `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const map = JSON.parse(readFileSync(${JSON.stringify(mapFile)}, "utf8"));
const url = new URL(process.argv[process.argv.length - 1]);
const ips = map[url.searchParams.get("name")] || [];
if (ips.length === 0) process.exit(1);
process.stdout.write(JSON.stringify({ Answer: ips.map((data) => ({ type: 1, data })) }));
`,
  );
  writeExecutable(
    join(bin, "timeout"),
    `#!/usr/bin/env node
const arg = process.argv[process.argv.length - 1];
const match = /\\/dev\\/tcp\\/([^/]+)\\//.exec(arg);
const ip = match ? match[1] : "";
const reachable = (process.env.FAKE_REACHABLE || "").split(",").filter(Boolean);
process.exit(reachable.includes(ip) ? 0 : 1);
`,
  );
  writeExecutable(
    join(bin, "ssh-keyscan"),
    `#!/usr/bin/env node
if (process.env.FAKE_KEYSCAN_FAIL) process.exit(1);
process.stdout.write("[ssh.github.com]:443 ssh-ed25519 AAAATESTKEY\\n");
`,
  );
  return bin;
}

function runEntrypoint(args, env) {
  return spawnSync("bash", [entrypoint, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function baseEnv(dir, bin, extra) {
  return {
    PATH: `${bin}:${process.env.PATH}`,
    GHA_DASH_DOH_HOSTS_FILE: join(dir, "hosts"),
    GHA_DASH_SSH_CONFIG_DIR: join(dir, "ssh_config.d"),
    GHA_DASH_SSH_KNOWN_HOSTS: join(dir, "ssh_known_hosts"),
    GHA_DASH_RUNNER_HOME: join(dir, "home"),
    ...extra,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("runner-no-proxy-entrypoint", () => {
  it("resolves through DoH, probes TCP 443 and rewrites marked hosts entries", () => {
    const dir = makeTempDir();
    const bin = makeFakeTools(dir, {
      "github.com": ["192.0.2.10", "192.0.2.11"],
      "api.github.com": ["192.0.2.20"],
    });
    const hosts = join(dir, "hosts");
    writeFileSync(hosts, "127.0.0.1 localhost\n");
    const env = baseEnv(dir, bin, {
      GHA_DASH_DOH_HOSTS: "github.com api.github.com",
      FAKE_REACHABLE: "192.0.2.11,192.0.2.20",
    });

    const first = runEntrypoint(["--once"], env);
    expect(first.status).toBe(0);
    const text = readFileSync(hosts, "utf8");
    expect(text).toContain("127.0.0.1 localhost\n");
    expect(text).toContain("192.0.2.11 github.com # actions-runner-doh\n");
    expect(text).toContain("192.0.2.20 api.github.com # actions-runner-doh\n");
    expect(text).not.toContain("192.0.2.10");

    const second = runEntrypoint(["--once"], env);
    expect(second.status).toBe(0);
    const rewritten = readFileSync(hosts, "utf8");
    const lines = rewritten.split("\n");
    expect(
      lines.filter((line) => line.endsWith(" github.com # actions-runner-doh")),
    ).toHaveLength(1);
    expect(
      lines.filter((line) =>
        line.endsWith(" api.github.com # actions-runner-doh"),
      ),
    ).toHaveLength(1);
  });

  it("falls back to configured addresses when DoH fails", () => {
    const dir = makeTempDir();
    const bin = makeFakeTools(dir, {});
    const hosts = join(dir, "hosts");
    writeFileSync(hosts, "");
    const env = baseEnv(dir, bin, {
      GHA_DASH_DOH_HOSTS: "github.com",
      GHA_DASH_DOH_FALLBACK_IPS: "github.com=192.0.2.50|192.0.2.51",
      FAKE_REACHABLE: "192.0.2.51",
    });

    const result = runEntrypoint(["--once"], env);
    expect(result.status).toBe(0);
    const text = readFileSync(hosts, "utf8");
    expect(text).toContain("192.0.2.51 github.com # actions-runner-doh\n");
    expect(text).not.toContain("192.0.2.50");
  });

  it("keeps a reachable pinned address and replaces an unreachable one", () => {
    const dir = makeTempDir();
    const bin = makeFakeTools(dir, { "github.com": ["192.0.2.31"] });
    const hosts = join(dir, "hosts");
    writeFileSync(hosts, "192.0.2.30 github.com # actions-runner-doh\n");
    const base = baseEnv(dir, bin, {
      GHA_DASH_DOH_HOSTS: "github.com",
    });

    const kept = runEntrypoint(["--once"], {
      ...base,
      FAKE_REACHABLE: "192.0.2.30",
    });
    expect(kept.status).toBe(0);
    expect(readFileSync(hosts, "utf8")).toContain("192.0.2.30 github.com");

    const replaced = runEntrypoint(["--once"], {
      ...base,
      FAKE_REACHABLE: "192.0.2.31",
    });
    expect(replaced.status).toBe(0);
    const text = readFileSync(hosts, "utf8");
    expect(text).toContain("192.0.2.31 github.com # actions-runner-doh\n");
    expect(text).not.toContain("192.0.2.30");
  });

  it("writes SSH-over-443 git, ssh and known_hosts configuration when enabled", () => {
    const dir = makeTempDir();
    const bin = makeFakeTools(dir, {});
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const env = baseEnv(dir, bin, {
      GHA_DASH_DOH_ENABLED: "false",
      GHA_DASH_GIT_SSH_OVER_443: "true",
    });

    const first = runEntrypoint(["--once"], env);
    expect(first.status).toBe(0);
    const sshConfig = readFileSync(
      join(dir, "ssh_config.d", "gha-dash-github.conf"),
      "utf8",
    );
    expect(sshConfig).toContain("Host github.com\n");
    expect(sshConfig).toContain("HostName ssh.github.com\n");
    expect(sshConfig).toContain("Port 443\n");
    expect(sshConfig).toContain("User git\n");
    expect(sshConfig).toContain("ConnectTimeout 15\n");
    expect(sshConfig).toContain("ServerAliveInterval 10\n");
    expect(sshConfig).toContain("ServerAliveCountMax 3\n");
    const gitconfig = readFileSync(join(home, ".gitconfig"), "utf8");
    expect(gitconfig).toContain("insteadOf = https://github.com/");
    expect(gitconfig).toContain("directory = *");
    const knownHosts = readFileSync(join(dir, "ssh_known_hosts"), "utf8");
    expect(knownHosts).toContain(
      "[ssh.github.com]:443 ssh-ed25519 AAAATESTKEY",
    );

    const second = runEntrypoint(["--once"], env);
    expect(second.status).toBe(0);
    expect(
      readFileSync(join(dir, "ssh_known_hosts"), "utf8").match(
        /\[ssh\.github\.com\]:443/g,
      ),
    ).toHaveLength(1);
  });

  it("execs the wrapped command when setup is disabled", () => {
    const dir = makeTempDir();
    const bin = makeFakeTools(dir, {});
    const result = runEntrypoint(["bash", "-c", "printf wrapped"], {
      PATH: `${bin}:${process.env.PATH}`,
      GHA_DASH_DOH_ENABLED: "false",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("wrapped");
  });
});
