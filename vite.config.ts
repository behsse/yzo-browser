import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";

/** Origins of the dev server, allowed in the UI's CSP only while developing. */
const DEV_ORIGINS = " ws://127.0.0.1:5173 http://127.0.0.1:5173";

/**
 * Removes the dev server's origins from the UI's Content-Security-Policy in the production build, so the
 * packaged interface cannot connect to whatever listens on that port.
 * @returns {Plugin} Vite plugin, build only.
 */
function productionCsp(): Plugin {
  return {
    name: "yzo-production-csp",
    apply: "build",
    transformIndexHtml(html) {
      if (!html.includes(DEV_ORIGINS)) throw new Error("index.html CSP: dev origins not found");
      return html.replace(DEV_ORIGINS, "");
    },
  };
}

// Relative base so the production build loads from file:// inside Electron.
export default defineConfig({
  base: "./",
  plugins: [react(), productionCsp()],
  build: { outDir: "dist", emptyOutDir: true },
  // CI runners (Windows above all) can take seconds on a first call, such as loading the ICU locale data
  // behind toLocaleDateString: the default 5 s timeout made the release build fail at random.
  test: { environment: "node", include: ["src/**/*.test.ts"], testTimeout: process.env.CI ? 30_000 : 5_000 },
});
