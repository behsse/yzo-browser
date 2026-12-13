import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blockedPageUrl, parseInternalUrl } from "./internalPages";

// Pure parts of the main process's protections (plain Node modules, no Electron needed).
const require = createRequire(import.meta.url);
const { isPrivateHost } = require("../../electron/favicon.cjs");
const { compileList, lookUp } = require("../../electron/safe-browsing.cjs");
const { isDangerousFile, cleanUrl } = require("../../electron/downloads.cjs");
const { addedPermissions } = require("../../electron/extension-permissions.cjs");
const { sha512File, signUpdateFile, isSignatureValid } = require("../../electron/update-signature.cjs");

describe("private hosts (favicon fetches)", () => {
  it("recognizes local and private addresses", () => {
    for (const host of ["localhost", "router", "printer.local", "127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "[::1]", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0"]) {
      expect(isPrivateHost(host), host).toBe(true);
    }
  });

  it("lets public hosts through", () => {
    for (const host of ["example.com", "8.8.8.8", "172.32.0.1", "2001:4860:4860::8888"]) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });
});

describe("malware and phishing lists", () => {
  const lists = { updatedAt: 0, domains: Object.create(null), prefixes: Object.create(null) };
  compileList(["! comment", "evil.example", "||files.example.org/payload.exe^$all", "||docs.example.net/forms/abc^$all", "bad rule$third-party"].join("\n"), "malware", lists);
  compileList("phish.example.com\n", "phishing", lists);

  it("blocks listed hosts and their subdomains", () => {
    expect(lookUp(lists, "https://evil.example/")).toBe("malware");
    expect(lookUp(lists, "http://a.b.evil.example/page")).toBe("malware");
    expect(lookUp(lists, "https://phish.example.com/login")).toBe("phishing");
  });

  it("blocks listed addresses but not the rest of their site", () => {
    expect(lookUp(lists, "https://files.example.org/payload.exe")).toBe("malware");
    expect(lookUp(lists, "https://files.example.org/payload.exe?x=1")).toBe("malware");
    expect(lookUp(lists, "https://files.example.org/payload.exe2")).toBeNull();
    expect(lookUp(lists, "https://files.example.org/")).toBeNull();
    expect(lookUp(lists, "https://docs.example.net/forms/abc/view")).toBe("malware");
  });

  it("ignores other sites, other schemes and unsupported rules", () => {
    expect(lookUp(lists, "https://notevil.example.com/")).toBeNull();
    expect(lookUp(lists, "https://example.com/")).toBeNull();
    expect(lookUp(lists, "file:///C:/evil.example")).toBeNull();
    expect(lookUp(lists, "not a url")).toBeNull();
    expect(lookUp(null, "https://evil.example/")).toBeNull();
    expect(Object.keys(lists.domains)).not.toContain("bad rule");
  });
});

describe("blocked page address", () => {
  it("round-trips the listed address and the page to go back to", () => {
    const url = blockedPageUrl("https://evil.example/a?b=c&d", "phishing", "https://news.example/");
    expect(parseInternalUrl(url)).toEqual({ kind: "blocked", url: "https://evil.example/a?b=c&d", threat: "phishing", from: "https://news.example/" });
  });

  it("refuses non-web targets and back pages", () => {
    expect(parseInternalUrl("yzo://blocked?url=javascript%3Aalert(1)&threat=malware").kind).toBe("notFound");
    expect(parseInternalUrl(blockedPageUrl("https://evil.example/", "other", "javascript:alert(1)"))).toEqual({
      kind: "blocked",
      url: "https://evil.example/",
      threat: "malware",
      from: "",
    });
  });
});

describe("downloads", () => {
  it("flags files that run code", () => {
    for (const name of ["setup.exe", "a.MSI", "run.bat", "x.ps1", "doc.lnk", "b.js", "c.hta", "d.scr", "e.docm", "f.dmg", "g.AppImage", "h.iso", "i.appinstaller", "j.diagcab", "k.cab", "l.scf", "m.svg", "n.html", "o.mht"]) {
      expect(isDangerousFile(name), name).toBe(true);
    }
    for (const name of ["photo.jpg", "notes.txt", "report.pdf", "archive.zip", "song.mp3", "README"]) {
      expect(isDangerousFile(name), name).toBe(false);
    }
  });

  it("records the origin without credentials", () => {
    expect(cleanUrl("https://user:secret@example.com/file.zip")).toBe("https://example.com/file.zip");
    expect(cleanUrl("data:text/plain,hi")).toBe("");
    expect(cleanUrl("nonsense")).toBe("");
  });
});

describe("extension permissions", () => {
  const shown = { permissions: ["storage", "tabs"], host_permissions: ["https://example.com/*"] };

  it("finds nothing new when the package matches what was shown", () => {
    expect(addedPermissions({ ...shown, permissions: ["storage", "tabs", "alarms"] }, shown)).toEqual([]);
  });

  it("lists new sites, every site and new sensitive APIs", () => {
    expect(addedPermissions({ ...shown, host_permissions: ["https://example.com/*", "https://bank.example/*"] }, shown)).toHaveLength(1);
    expect(addedPermissions({ ...shown, content_scripts: [{ matches: ["<all_urls>"] }] }, shown)).toHaveLength(1);
    expect(addedPermissions({ ...shown, permissions: ["storage", "tabs", "history", "nativeMessaging"] }, shown)).toHaveLength(2);
  });
});

describe("update signatures", () => {
  it("accepts the signed file only, under its own name", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "yzo-sig-"));
    try {
      const file = path.join(dir, "Yzo-Setup-1.2.3-x64.exe");
      writeFileSync(file, "installer bytes");
      const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });
      const other = generateKeyPairSync("ed25519", { publicKeyEncoding: { type: "spki", format: "pem" } }).publicKey;
      const signature = await signUpdateFile(file, "Yzo-Setup-1.2.3-x64.exe", privateKey);
      const sha512 = await sha512File(file);
      expect(isSignatureValid("Yzo-Setup-1.2.3-x64.exe", sha512, signature, [publicKey])).toBe(true);
      expect(isSignatureValid("Yzo-Setup-1.2.3-x64.exe", sha512, signature, [other, publicKey])).toBe(true);
      expect(isSignatureValid("Yzo-Setup-1.2.4-x64.exe", sha512, signature, [publicKey])).toBe(false);
      writeFileSync(file, "tampered bytes");
      expect(isSignatureValid("Yzo-Setup-1.2.3-x64.exe", await sha512File(file), signature, [publicKey])).toBe(false);
      expect(isSignatureValid("Yzo-Setup-1.2.3-x64.exe", sha512, signature, [other])).toBe(false);
      expect(isSignatureValid("Yzo-Setup-1.2.3-x64.exe", sha512, "not base64!", [publicKey])).toBe(false);
      expect(isSignatureValid("Yzo-Setup-1.2.3-x64.exe", sha512, signature, [])).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("packaged build", () => {
  const electronDir = path.join(__dirname, "../../electron");
  const sources = readdirSync(electronDir)
    .filter((name) => name.endsWith(".cjs"))
    .map((name) => [name, readFileSync(path.join(electronDir, name), "utf8")] as const);

  it("never reads package.json's build settings (electron-builder leaves them out of the app)", () => {
    for (const [name, source] of sources) expect(source, name).not.toMatch(/package\.json["')]*\)?\s*\.?\s*build|\{\s*build\s*\}\s*=\s*require\(["'][^"']*package\.json/);
  });

  it("ignores development environment variables once installed", () => {
    const main = sources.find(([name]) => name === "main.cjs")?.[1] ?? "";
    expect(main).toMatch(/DEV_URL = app\.isPackaged \? undefined : process\.env\.VITE_DEV_SERVER_URL/);
    expect(main).toMatch(/DEFAULT_SYNC_URL = app\.isPackaged \? PRODUCTION_SYNC_URL/);
  });
});

describe("notices", () => {
  const { noticePage } = require("../../electron/notice.cjs");

  it("escapes the site name and only links to the action placeholder", () => {
    const html = decodeURIComponent(noticePage('<img src=x onerror="alert(1)"> is full screen', "Allow").slice("data:text/html;charset=utf-8,".length));
    expect(html).not.toContain("<img");
    expect(html).toContain("&#60;img");
    expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(["https://yzo-notice.invalid/action"]);
    expect(html).not.toMatch(/<script/i);
  });
});

describe("UI content security policy", () => {
  const fs = require("node:fs");
  const html: string = fs.readFileSync(require("node:path").join(__dirname, "../../index.html"), "utf8");
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? "";

  it("forbids plugins, <base> and form submissions", () => {
    for (const directive of ["object-src 'none'", "base-uri 'none'", "form-action 'none'", "script-src 'self'"]) expect(csp).toContain(directive);
  });

  it("drops the dev server's origins from the production build", () => {
    const config: string = fs.readFileSync(require("node:path").join(__dirname, "../../vite.config.ts"), "utf8");
    const origins = /DEV_ORIGINS = "([^"]+)"/.exec(config)?.[1];
    expect(origins && csp.includes(origins)).toBe(true);
    expect(config).toMatch(/apply: "build"/);
  });
});

describe("malware lists on every request", () => {
  it("cancels scripts and images to listed addresses, even where the shield is off", () => {
    const shield: string = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../electron/shield.cjs"), "utf8");
    const listener = shield.slice(shield.indexOf("onBeforeRequest("));
    expect(listener.indexOf("isThreat(details.url)")).toBeGreaterThan(-1);
    expect(listener.indexOf("isThreat(details.url)")).toBeLessThan(listener.indexOf("activeFor(details.webContentsId)"));
  });
});

describe("extension pages opened by sites", () => {
  const { isWebAccessible, matchesPattern } = require("../../electron/web-accessible.cjs");
  const mv3 = {
    web_accessible_resources: [
      { resources: ["/strictblock.html"], matches: ["<all_urls>"], use_dynamic_url: true },
      { resources: ["img/*.png", "/widget.html"], matches: ["https://*.example.com/*"] },
    ],
  };

  it("only allows files listed as web accessible for the page", () => {
    expect(isWebAccessible(mv3, "/dashboard.html", "https://www.example.com/")).toBe(false);
    expect(isWebAccessible(mv3, "/widget.html", "https://www.example.com/a")).toBe(true);
    expect(isWebAccessible(mv3, "/img/logo.png", "https://example.com/")).toBe(true);
    expect(isWebAccessible(mv3, "/widget.html", "https://evil.test/")).toBe(false);
    expect(isWebAccessible(mv3, "/widget.html", "https://example.com.evil.test/")).toBe(false);
    // Reachable only at the dynamic address.
    expect(isWebAccessible(mv3, "/strictblock.html", "https://www.example.com/")).toBe(false);
    expect(isWebAccessible({ web_accessible_resources: ["page.html"] }, "/page.html", "https://a.test/")).toBe(true);
    expect(isWebAccessible({}, "/page.html", "https://a.test/")).toBe(false);
  });

  it("matches extension match patterns", () => {
    expect(matchesPattern("<all_urls>", "https://a.test/x")).toBe(true);
    expect(matchesPattern("*://*/*", "http://a.test/")).toBe(true);
    expect(matchesPattern("https://a.test/docs/*", "https://a.test/blog")).toBe(false);
    expect(matchesPattern("https://*.a.test/*", "https://a.test/")).toBe(true);
    expect(matchesPattern("https://*.a.test/*", "https://xa.test/")).toBe(false);
  });

  it("checks every way a page opens tabs and windows", () => {
    const main: string = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../electron/main.cjs"), "utf8");
    expect(main).toMatch(/!isNavigableUrl\(url\) \|\| !mayOpenFrom\(contents, url\)/);
    expect(main).toMatch(/isNavigableUrl\(params\.linkURL\) && mayOpenFrom\(guest, params\.linkURL\)/);
    expect(main).toMatch(/mayOpenWindow\(contents, referrer\.url\)/);
    expect(main.match(/protectPopup: protectWindowContents/g)?.length).toBe(2);
  });
});

describe("release workflow", () => {
  it("gives the write token to the publishing step only", () => {
    const workflow: string = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../.github/workflows/release.yml"), "utf8");
    const build = workflow.slice(workflow.indexOf("\n  build:"), workflow.indexOf("\n  publish:"));
    const tokenLines = build.split("\n").filter((line) => line.includes("GH_TOKEN:"));
    expect(tokenLines).toHaveLength(1);
    expect(build.indexOf("GH_TOKEN:")).toBeGreaterThan(build.indexOf("- name: Build and publish"));
    expect(build.indexOf("GH_TOKEN:")).toBeLessThan(build.indexOf("- name: Smoke test"));
  });
});

describe("pop-up blocker in frames", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const read = (file: string): string => fs.readFileSync(path.join(__dirname, "../../electron", file), "utf8");

  it("runs session preloads in iframes only with the sandbox on", () => {
    expect(read("views.cjs")).toMatch(/sandbox: true, nodeIntegrationInSubFrames: true/);
    expect(read("main.cjs")).toMatch(/sandbox: true,\s*\/\/[^\n]*\n\s*nodeIntegrationInSubFrames: true/);
  });

  it("counts only real clicks, reported before the window request", () => {
    const preload = read("activation.preload.cjs");
    expect(preload).toMatch(/event\.isTrusted/);
    expect(preload).toMatch(/ipcRenderer\.sendSync\("page:activation"\)/);
    expect(read("main.cjs")).toMatch(/event\.returnValue = null/);
  });
});

describe("page dialogs, leaving pages and long hosts", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const read = (file: string): string => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");

  it("turns Electron's dialogs off in tabs and popups, for Yzo's own", () => {
    expect(read("electron/views.cjs")).toMatch(/disableDialogs: true/);
    expect(read("electron/main.cjs")).toMatch(/disableDialogs: true/);
    expect(read("electron/main.cjs")).toMatch(/id: "yzo-dialogs", type: "frame"/);
    expect(read("electron/dialogs.preload.cjs")).toMatch(/ipcRenderer\.sendSync\("page:dialog"/);
  });

  it("names the site in a dialog and lets the user stop its dialogs", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(/message: t\("page\.dialogFrom", \{ host \}\)/);
    expect(main).toMatch(/count > 1 && \{ checkboxLabel: t\("page\.stopDialogs"\) \}/);
    expect(main).toMatch(/if \(dialogs\.stopped\.has\(site\)\)/);
  });

  it("asks before leaving a page that wants to keep the user", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(/contents\.on\("will-prevent-unload"/);
    expect((main.match(/askBeforeLeaving\((guest|contents)\);/g) ?? []).length).toBe(2);
  });

  it("lets a link or window opened with noreferrer open after a click", () => {
    expect(read("electron/main.cjs")).toMatch(/function openerWasClicked\(clicked, openerUrl\) \{\n  if \(!openerUrl\) return true;/);
  });

  it("cuts long hosts at their start, keeping the site's domain visible", () => {
    expect(read("src/styles.css")).toMatch(/\.topbar \.topbar-host \{[^}]*direction: rtl;/);
    expect(read("src/styles.css")).toMatch(/\.topbar \.topbar-host-text \{[^}]*direction: ltr;/);
    expect(read("electron/main.cjs")).toMatch(/const host = elideHostStart\(hostOf\(url\)\)/);
  });

  it("has every new message in both languages", () => {
    const en = JSON.parse(read("shared/locales/en.json"));
    const fr = JSON.parse(read("shared/locales/fr.json"));
    for (const key of ["common.ok", "page.dialogFrom", "page.stopDialogs", "page.leaveTitle", "page.leaveDetail", "page.leave", "page.stay"]) {
      expect(en[key]).toBeTruthy();
      expect(fr[key]).toBeTruthy();
    }
  });
});
