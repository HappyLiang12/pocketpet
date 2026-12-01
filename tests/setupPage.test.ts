import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE } from "../src/appearance.js";
import type { Lang } from "../src/i18n.js";
import { setupAssets, setupDeniedHtml, setupPageHtml, unauthorizedHtml } from "../src/setupPage.js";

const base = {
  qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"><rect /></svg>',
  ipUrls: ["http://192.168.1.5:7788/?token=tok"],
  localUrl: "http://happy-local:7788/?token=tok",
  port: 7788,
  hostname: "happy-local.local",
  assets: { js: "/assets/web/assets/setup-abc.js", css: ["/assets/web/assets/setup-abc.css"] },
  host: { os: "Windows", osVersion: "10.0.22631", bridgeVersion: "0.1.0" },
  serviceRunning: null,
  logPath: "~/.pocketpet/logs/bridge.log",
  appearance: DEFAULT_APPEARANCE,
};

describe("setupPageHtml", () => {
  it("renders the OS-neutral dashboard with Pair, Look and System", () => {
    const html = setupPageHtml(base);
    expect(html).toContain("PocketPet Setup");
    expect(html).toContain("This computer");
    expect(html).toContain("Windows");
    expect(html).toContain("Pair");
    expect(html).toContain("Look");
    expect(html).toContain("System");
    expect(html).toContain("Open phone view");
    expect(html).toContain("Open Studio");
    expect(html).not.toContain("Mac-only");
    expect(html).not.toContain("Mac only");
    expect(html).not.toMatch(/\bMac\b/);
  });

  it("injects only same-origin hashed setup assets and no inline script", () => {
    const html = setupPageHtml(base);
    expect(html).toContain('<script type="module" src="/assets/web/assets/setup-abc.js"></script>');
    expect(html).toContain('<link rel="stylesheet" href="/assets/web/assets/setup-abc.css">');
    expect(html).not.toMatch(/<script(?![^>]*src=)[^>]*>/);
    expect(html).not.toContain("http://evil");
  });

  it("renders the no-JS fallback with QR, URLs, aligned look values and system info", () => {
    const html = setupPageHtml(base);
    expect(html).toContain("<svg");
    expect(html).toContain("?token=tok");
    expect(html).toContain("loopback");
    expect(html).toContain('class="look-fallback-summary"');
    expect(html).toContain("Clock");
    expect(html).toContain("Pet size");
    expect(html).toContain("stack · 16");
    expect(html).toContain("Bridge version");
    // The hydrated app owns the look-summary markup; the shell only has the
    // static fallback summary.
    expect(html).not.toContain('class="look-summary"');
  });

  it("hides copy controls without JavaScript and keeps URLs and commands selectable", () => {
    const html = setupPageHtml(base);
    expect(html).toContain("<noscript><style>.copy-button { display: none; }</style></noscript>");
    expect(html).toContain('id="pair-lan-0"');
    expect(html).toContain("http://192.168.1.5:7788/?token=tok");
    expect(html).toContain('id="pair-usb-url"');
    expect(html).toContain("adb reverse tcp:7788 tcp:7788");
    expect(html).toContain('id="service-status-command"');
    expect(html).toContain('id="service-install-command"');
  });

  it("embeds the trusted QR SVG and every pairing URL", () => {
    const html = setupPageHtml(base);
    expect(html).toContain('<svg xmlns="http://www.w3.org/2000/svg"><rect /></svg>');
    expect(html).toContain(base.ipUrls[0]!);
    expect(html).toContain(base.localUrl);
    expect(html).toContain("http://127.0.0.1:7788/?token=tok");
  });

  it("opens the phone view on the first LAN URL, falling back to the USB URL", () => {
    expect(setupPageHtml(base)).toContain(`href="${base.ipUrls[0]}" target="_blank" rel="noreferrer">Open phone view</a>`);
    const usbOnly = setupPageHtml({ ...base, ipUrls: [], localUrl: null, qrSvg: "", usbUrl: "http://127.0.0.1:7788/?token=tok" });
    expect(usbOnly).toContain('href="http://127.0.0.1:7788/?token=tok" target="_blank" rel="noreferrer">Open phone view</a>');
    expect(usbOnly).toContain("http://127.0.0.1:7788/?token=tok");
    expect(usbOnly).toContain("adb reverse tcp:7788 tcp:7788");
  });

  it("renders the disabled Open Studio and a JavaScript note without the hydrated Look app", () => {
    const html = setupPageHtml(base);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*disabled[^>]*>Open Studio<\/button>/);
    expect(html).toContain("Enable JavaScript");
    expect(html).not.toContain("not available in this build");
    expect(html).toContain("100%");
    // The interactive summary, preview and picker appear only after hydration.
    expect(html).not.toContain('class="look-summary"');
    expect(html).not.toContain('class="look-frames"');
    expect(html).not.toContain("look-pets");
  });

  it("keeps the System card scope and login service status", () => {
    const html = setupPageHtml({ ...base, serviceRunning: false });
    expect(html).toContain('<div class="system-row"><dt>Scope</dt><dd>loopback-only</dd></div>');
    expect(html).toContain('<div class="system-row"><dt>Login service</dt><dd><span class="status-dot status-warning" aria-hidden="true"></span>Not running</dd></div>');
    expect(html).not.toMatch(/\bMac\b/);
  });

  it("offers Portable Mode as a no-admin login alternative", () => {
    for (const lang of ["en", "zh-Hant", "zh-Hans"] as const) {
      const html = setupPageHtml({ ...base, lang });
      expect(html).toContain('id="startup-install-command"');
      expect(html).toContain("pocketpet startup install");
      expect(html).toContain("Portable Mode");
    }
  });

  it("shows Portable Mode only on Windows hosts", () => {
    const mac = setupPageHtml({ ...base, host: { ...base.host, os: "macOS" } });
    expect(mac).not.toContain('id="startup-install-command"');
    expect(mac).not.toContain("pocketpet startup install");
  });

  it("renders copy targets for URLs, commands and diagnostics without a token in diagnostics", () => {
    const html = setupPageHtml(base);
    expect(html).toContain('id="pair-lan-0"');
    expect(html).toContain('data-copy-target="pair-lan-0"');
    expect(html).toContain('id="pair-usb-url"');
    expect(html).toContain('id="service-status-command"');
    expect(html).toContain('id="service-install-command"');
    expect(html).toContain('id="system-diagnostics"');
    expect(html).toContain('class="button copy-button" data-copy-target="system-diagnostics"');
    const diagnostics = html.slice(html.indexOf('id="system-diagnostics"')).split("</p>")[0] ?? "";
    expect(diagnostics).toContain("7788");
    expect(diagnostics).toContain("Windows 10.0.22631");
    expect(diagnostics).toContain("0.1.0");
    expect(diagnostics).toContain("bridge.log");
    expect(diagnostics).not.toContain("?token=");
    expect(diagnostics).not.toContain("tok");
  });

  it("renders the USB copy target in every language", () => {
    for (const lang of ["en", "zh-Hant", "zh-Hans"] as const) {
      const html = setupPageHtml({ ...base, lang });
      expect(html, `id ${lang}`).toContain('id="pair-usb-url"');
      expect(html, `button ${lang}`).toContain('data-copy-target="pair-usb-url"');
      expect(html, `url ${lang}`).toContain("http://127.0.0.1:7788/?token=tok");
    }
  });

  it("renders copyable USB helper commands and localized restore guidance", () => {
    const notes: Array<[Lang, string, string]> = [
      ["en", "restores", "replug"],
      ["zh-Hant", "恢復", "重新插拔"],
      ["zh-Hans", "恢复", "重新插拔"],
    ];
    for (const [lang, restoreWord, replugWord] of notes) {
      const html = setupPageHtml({ ...base, lang });
      const contains = (value: string, label: string) => expect(html.includes(value), `${lang} ${label}`).toBe(true);
      contains('id="pair-usb-reverse-command">adb reverse tcp:7788 tcp:7788</code>', "raw command");
      contains('data-copy-target="pair-usb-reverse-command"', "raw copy");
      contains('id="pair-usb-command">pocketpet usb</code>', "helper command");
      contains('data-copy-target="pair-usb-command"', "helper copy");
      contains('id="pair-usb-watch-command">pocketpet usb --watch</code>', "watch command");
      contains('data-copy-target="pair-usb-watch-command"', "watch copy");
      contains(restoreWord, "restore note");
      contains(replugWord, "replug note");
      contains("PC Suite", "PC Suite note");
    }
  });

  it("renders a running login service and a header bridge status dot", () => {
    const html = setupPageHtml({ ...base, serviceRunning: true });
    expect(html).toContain(
      '<div class="bridge-status"><span class="status-dot status-success" aria-hidden="true"></span>Bridge · Running</div>',
    );
    expect(html).toMatch(
      /<div class="system-row"><dt>Login service<\/dt><dd><span class="status-dot status-success" aria-hidden="true"><\/span>Running<\/dd><\/div>/,
    );
  });

  it("omits the QR panel and shows a QR-unavailable note when the SVG is empty", () => {
    const html = setupPageHtml({ ...base, qrSvg: "" });
    expect(html).not.toContain('class="qr"');
    expect(html).not.toContain("point it at the QR code above");
    expect(html).toContain("QR code could not be generated");
  });

  it("omits the .local section when no hostname is available", () => {
    const html = setupPageHtml({ ...base, localUrl: null, hostname: null });
    expect(html).not.toContain("Bonjour");
    expect(html).not.toContain('id="pair-local-url"');
  });

  it("escapes injected URLs and hostile hostnames", () => {
    const evil = 'http://192.168.1.5:7788/?token="><script>alert(1)</script>';
    const html = setupPageHtml({ ...base, qrSvg: "<svg></svg>", ipUrls: [evil], localUrl: null, hostname: 'x"><script>alert(1)</script>.local' });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    const htmlWithImage = setupPageHtml({ ...base, localUrl: 'http://x"><img src=x onerror=alert(1)>.local:7788/' });
    expect(htmlWithImage).not.toContain("<img");
    expect(htmlWithImage).toContain("&lt;img");
  });

  it("renders localized dashboard copy in all three languages", () => {
    expect(setupPageHtml({ ...base, lang: "zh-Hant" })).toContain("三步完成配對");
    expect(setupPageHtml({ ...base, lang: "zh-Hant" })).toContain("此電腦");
    expect(setupPageHtml({ ...base, lang: "zh-Hans" })).toContain("三步完成配对");
    expect(setupPageHtml({ ...base, lang: "zh-Hans" })).toContain("这台电脑");
    expect(setupPageHtml({ ...base, lang: "zh-Hans" })).not.toContain("配對");
  });

  it("uses Setup titles and a localized tab nav label in all three languages", () => {
    expect(setupPageHtml(base)).toContain("<title>PocketPet Setup</title>");
    expect(setupPageHtml(base)).toContain('<nav class="setup-tabs" aria-label="Sections">');
    const traditional = setupPageHtml({ ...base, lang: "zh-Hant" });
    expect(traditional).toContain("<title>PocketPet 設定</title>");
    expect(traditional).toContain('<h1 class="setup-title">PocketPet 設定</h1>');
    expect(traditional).toContain('<nav class="setup-tabs" aria-label="區段">');
    const simplified = setupPageHtml({ ...base, lang: "zh-Hans" });
    expect(simplified).toContain("<title>PocketPet 设置</title>");
    expect(simplified).toContain('<h1 class="setup-title">PocketPet 设置</h1>');
    expect(simplified).toContain('<nav class="setup-tabs" aria-label="分区">');
  });
});

describe("setupDeniedHtml", () => {
  it("uses computer-only denied copy in all languages", () => {
    for (const lang of ["en", "zh-Hant", "zh-Hans"] as const) {
      const html = setupDeniedHtml(7788, lang);
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).not.toContain("?token=");
      expect(html).not.toContain("Mac-only");
    }
    expect(setupDeniedHtml(7788, "en")).toContain("computer");
    expect(setupDeniedHtml(7788, "zh-Hant")).toContain("電腦");
    expect(setupDeniedHtml(7788, "zh-Hans")).toContain("电脑");
  });
});

describe("unauthorizedHtml", () => {
  it("explains the cleaned URL and points to setup in all languages", () => {
    for (const lang of ["en", "zh-Hant", "zh-Hans"] as const) {
      const html = unauthorizedHtml(7788, lang);
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain("http://127.0.0.1:7788/setup");
      expect(html).not.toContain("?token=");
      expect(html).not.toContain("<script");
      expect(html).not.toMatch(/\bMac\b/);
    }
    expect(unauthorizedHtml(7788, "en")).toContain("HttpOnly");
    expect(unauthorizedHtml(7788, "zh-Hant")).toContain("尚未配對");
    expect(unauthorizedHtml(7788, "zh-Hans")).toContain("尚未配对");
  });
});

describe("setupAssets", () => {
  it("reads the setup entry from a Vite manifest and falls back safely", () => {
    const dir = mkdtempSync(join(tmpdir(), "pocketpet-manifest-"));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({
      "src/setup/main.ts": { isEntry: true, file: "assets/setup-abc.js", css: ["assets/setup-abc.css"] },
    }));
    expect(setupAssets(dir)).toEqual({
      js: "/assets/web/assets/setup-abc.js",
      css: ["/assets/web/assets/setup-abc.css"],
    });
    rmSync(dir, { recursive: true, force: true });
    expect(setupAssets(dir)).toEqual({ js: "", css: [] });
  });
});
