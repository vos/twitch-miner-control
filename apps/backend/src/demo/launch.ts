/** Starts the built backend, unmodified, on a freshly seeded demo folder. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { seedDemo } from "./seed.js";

const PASSWORD = "demo";
const READY_TIMEOUT_MS = 30_000;

export interface DemoOptions {
  /** The backend's build output. */
  distDir: string;
  /** Replaced if it holds an earlier demo, refused if it holds anything else. */
  dataDir: string;
  port: number;
  /** The built frontend. Without it only the API is served. */
  staticRoot?: string;
  /**
   * Holds the app at this time, with no activity after the start, for
   * screenshots and tests. Without it the demo runs in real time.
   */
  now?: number;
}

export interface Demo {
  url: string;
  password: string;
  stop(): Promise<void>;
}

/** Resolves once the simulated miner is running. */
export async function startDemo(options: DemoOptions): Promise<Demo> {
  const dataDir = resolve(options.dataDir);
  const distDir = resolve(options.distDir);
  const now = options.now ?? Date.now();
  // Before seeding: a demo already running there may be using the folder.
  await requireFreePort(options.port);
  seedDemo(dataDir, now);

  // Only what a process needs to run. The rest of the caller's environment
  // may be a real installation's settings.
  const inherited = Object.fromEntries(["PATH", "HOME", "TZ", "LANG"]
    .flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]])));
  const child = spawn(
    process.execPath,
    ["--import", pathToFileURL(join(distDir, "demo", "preload.js")).href, join(distDir, "index.js")],
    {
      cwd: dataDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...inherited,
        APP_PASSWORD: PASSWORD,
        DATA_DIR: dataDir,
        PORT: String(options.port),
        PYTHON_BIN: "python3",
        PYTHON_DIR: resolve(distDir, "..", "..", "..", "python", "demo"),
        STATIC_ROOT: options.staticRoot === undefined
          ? join(dataDir, "no-frontend") : resolve(options.staticRoot),
        ...(options.now !== undefined && { DEMO_FROZEN_AT_MS: String(options.now) }),
      },
    },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => { output = (output + String(chunk)).slice(-4_000); });
  }
  const exited = once(child, "exit");
  const running = () => child.exitCode === null && child.signalCode === null;

  const demo: Demo = {
    url: `http://127.0.0.1:${options.port}`,
    password: PASSWORD,
    // The backend stops the miner and its helpers on SIGTERM, then exits.
    async stop() {
      if (running()) child.kill("SIGTERM");
      await exited;
    },
  };

  const deadline = performance.now() + READY_TIMEOUT_MS;
  while (!await minerRunning(demo)) {
    if (!running() || performance.now() > deadline) {
      await demo.stop();
      throw new Error(`the demo did not start:\n${output}`);
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  return demo;
}

async function requireFreePort(port: number): Promise<void> {
  const probe = createServer().listen(port, "0.0.0.0");
  try {
    await once(probe, "listening");
  } catch (cause) {
    throw new Error(`port ${port} is in use, perhaps by another demo`, { cause });
  }
  probe.close();
  await once(probe, "close");
}

async function minerRunning(demo: Demo): Promise<boolean> {
  try {
    const login = await fetch(`${demo.url}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: demo.password }),
    });
    const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const status = await fetch(`${demo.url}/api/status`, { headers: { cookie } });
    return (await status.json() as { miner?: string }).miner === "RUNNING";
  } catch {
    // Not listening yet.
    return false;
  }
}
