import { exec } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./server.js";
import { getListenHost } from "./services/config.js";
import {
  initAppState,
  startBackgroundRefresh,
  stopBackgroundRefresh,
} from "./state.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function getVersion(): string {
  // In production (dist/), package.json is one level up
  for (const dir of [__dirname, join(__dirname, "..")]) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
      return pkg.version;
    } catch {
      // try next
    }
  }
  return "unknown";
}

function parseArgs(): { port?: number; open: boolean } {
  const args = process.argv.slice(2);
  let port: number | undefined;
  let open = true;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help" || args[i] === "-h") {
      console.log(`gha-dash v${getVersion()} — local GitHub Actions CI panel

Usage: gha-dash [options]

Options:
  -p, --port N   Server port (default: 3131, configurable in settings)
      --no-open  Don't auto-open browser
  -h, --help     Show this help
  -v, --version  Show version

Environment:
  GH_TOKEN / GITHUB_TOKEN       GitHub token (defaults to \`gh auth token\`)
  GHA_DASH_REPOS                Comma-separated owner/repo list to watch
  GHA_DASH_CONFIG_DIR           Directory for config.json and cache.json
  GHA_DASH_HOST                 Bind address (default 127.0.0.1)
  GHA_DASH_PORT                 Server port (unless --port is passed)
  GHA_DASH_REFRESH_INTERVAL     Seconds between full refreshes
  GITHUB_API_URL                REST base URL (default https://api.github.com)`);
      process.exit(0);
    } else if (args[i] === "--version" || args[i] === "-v") {
      console.log(getVersion());
      process.exit(0);
    } else if ((args[i] === "--port" || args[i] === "-p") && args[i + 1]) {
      port = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--no-open") {
      open = false;
    }
  }

  return { port, open };
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "start"
        : "xdg-open";

  exec(`${cmd} ${url}`, () => {
    // Ignore errors — browser open is best-effort
  });
}

async function main() {
  const flags = parseArgs();
  const state = await initAppState();
  const app = createApp();
  const envPort = Number(process.env.GHA_DASH_PORT);
  const port =
    flags.port ??
    (Number.isInteger(envPort) && envPort > 0 ? envPort : state.config.port);

  const host = getListenHost();
  const server = app.listen(port, host, () => {
    console.log(`\ngha-dash running at http://localhost:${port}\n`);
    if (flags.open) openBrowser(`http://localhost:${port}`);
  });

  startBackgroundRefresh();

  const shutdown = () => {
    console.log("\nShutting down...");
    stopBackgroundRefresh();
    server.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
