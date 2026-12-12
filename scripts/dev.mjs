// `pnpm dev`: starts Vite, waits for it, then starts Electron on it; stopping one stops the other.
// Replaces concurrently, wait-on and cross-env, whose dependencies had security advisories.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HOST = "127.0.0.1";
const PORT = 5173;
const WAIT_MS = 60_000;

/** @type {import("node:child_process").ChildProcess[]} */
const children = [];

/**
 * Stops every child process and exits.
 * @param {number} code Exit code.
 */
function stopAll(code) {
  for (const child of children) if (child.exitCode === null) child.kill();
  process.exit(code);
}

/**
 * Starts a child process sharing this terminal; when it ends, everything ends.
 * @param {string} command Executable.
 * @param {string[]} args Arguments.
 * @param {NodeJS.ProcessEnv} [env] Environment.
 */
function start(command, args, env = process.env) {
  const child = spawn(command, args, { cwd: root, env, stdio: "inherit" });
  child.on("exit", (code) => stopAll(code ?? 0));
  children.push(child);
}

/**
 * Resolves once a TCP port accepts connections.
 * @param {string} host Host.
 * @param {number} port Port.
 * @param {number} timeoutMs Give up after this delay.
 * @returns {Promise<void>}
 */
function waitForPort(host, port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, host);
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error(`Vite did not start on ${host}:${port}`));
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

const viteBin = path.join(path.dirname(require.resolve("vite/package.json")), "bin", "vite.js");
start(process.execPath, [viteBin, "--host", HOST, "--port", String(PORT), "--strictPort"]);
await waitForPort(HOST, PORT, WAIT_MS).catch((error) => {
  console.error(error.message);
  stopAll(1);
});
const electron = /** @type {string} */ (require("electron"));
start(electron, ["."], { ...process.env, VITE_DEV_SERVER_URL: `http://${HOST}:${PORT}` });
