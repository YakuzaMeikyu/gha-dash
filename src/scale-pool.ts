import { readFile } from "node:fs/promises";
import {
  createDockerClient,
  createGitHubClient,
  parseScalePoolConfigFile,
  parseScalePoolInvocation,
  reconcilePoolScale,
  resolveScalePoolSettings,
  type ScalePoolConfigFile,
} from "./services/scalePool.js";

function parseArgs(argv: string[]): { configPath: string | null } {
  let configPath: string | null = null;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--config") {
      const value = argv[index + 1];
      if (!value) throw new Error("--config requires a file path");
      configPath = value;
      index++;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return { configPath };
}

async function loadConfigFile(path: string): Promise<ScalePoolConfigFile> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch (err) {
    throw new Error(
      `Cannot read scale pool config ${path}: ${(err as Error).message}`,
      { cause: err },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Cannot parse scale pool config ${path}: ${(err as Error).message}`,
      { cause: err },
    );
  }
  return parseScalePoolConfigFile(parsed);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const invocation = parseScalePoolInvocation(env);
  const configPath =
    args.configPath ?? (env.GHA_DASH_SCALE_CONFIG?.trim() || null);
  const file = configPath
    ? await loadConfigFile(configPath)
    : { defaults: {}, pools: {} };
  const settings = resolveScalePoolSettings({
    env,
    platform: process.platform,
    pool: invocation.pool,
    file,
  });
  const token = env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error("GH_TOKEN or GITHUB_TOKEN is required");
  }
  const github = createGitHubClient({
    apiUrl: settings.githubApiUrl,
    token,
  });
  const docker = createDockerClient({ socketPath: settings.dockerSocket });
  const result = await reconcilePoolScale({
    ...invocation,
    settings,
    github,
    docker,
    nowMs: Date.now(),
  });
  console.log(JSON.stringify(result));
}

main().catch((err: unknown) => {
  console.error(
    `scale-pool: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exitCode = 1;
});
