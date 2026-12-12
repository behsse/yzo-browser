// Launches the packaged app (electron-builder's unpacked folder) with a throwaway profile and checks it
// really starts: the interface must load and save its state within the time limit. Catches what unit
// tests cannot see, such as code that only breaks once packaged (0.13.0 closed at startup because the
// packaged package.json has no "build" settings).
//
//   node scripts/smoke-test.mjs [release folder]   (default: release)
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const TIMEOUT_MS = 120_000;
const POLL_MS = 1000;
const STATE_FILE = "yzo-state.json";

/**
 * Finds the packaged executable for this system in the release folder.
 * @param {string} release electron-builder output folder.
 * @returns {string} Executable path.
 */
function findExecutable(release) {
  const folders = readdirSync(release);
  if (process.platform === "win32") return path.join(release, "win-unpacked", "Yzo.exe");
  if (process.platform === "darwin") {
    const arch = process.arch === "arm64" ? "mac-arm64" : "mac";
    const folder = folders.includes(arch) ? arch : folders.find((f) => f.startsWith("mac"));
    return path.join(release, folder ?? arch, "Yzo.app", "Contents", "MacOS", "Yzo");
  }
  const folder = folders.find((f) => f.startsWith("linux") && f.endsWith("unpacked")) ?? "linux-unpacked";
  const dir = path.join(release, folder);
  const name = readdirSync(dir).find((f) => f.toLowerCase() === "yzo") ?? "yzo";
  return path.join(dir, name);
}

/**
 * Stops the app and the processes it started.
 * @param {import("node:child_process").ChildProcess} child App process.
 */
function stop(child) {
  if (child.exitCode !== null) return;
  if (process.platform === "win32") spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

const release = path.resolve(process.argv[2] ?? "release");
const executable = findExecutable(release);
if (!existsSync(executable)) {
  console.error(`Packaged app not found: ${executable}`);
  process.exit(1);
}
const profile = mkdtempSync(path.join(tmpdir(), "yzo-smoke-"));
console.log(`Starting ${executable}`);
const child = spawn(executable, [`--user-data-dir=${profile}`], {
  stdio: ["ignore", "inherit", "inherit"],
  detached: process.platform !== "win32",
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1" },
});
let exitCode = null;
child.on("exit", (code) => (exitCode = code ?? -1));

const started = Date.now();
let ok = false;
while (Date.now() - started < TIMEOUT_MS) {
  if (existsSync(path.join(profile, STATE_FILE))) {
    ok = true;
    break;
  }
  if (exitCode !== null) break;
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}
stop(child);
await new Promise((resolve) => setTimeout(resolve, 2000));
rmSync(profile, { recursive: true, force: true, maxRetries: 5 });

if (ok) {
  console.log(`Yzo started and saved its state in ${Math.round((Date.now() - started) / 1000)} s.`);
} else {
  console.error(exitCode !== null ? `Yzo exited with code ${exitCode} before its interface loaded.` : `Yzo's interface did not load within ${TIMEOUT_MS / 1000} s.`);
  process.exit(1);
}
