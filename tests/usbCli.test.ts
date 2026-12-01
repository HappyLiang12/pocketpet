import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main, runUsb } from "../src/cli.js";
import { configPath } from "../src/config.js";
import type { PrivatePaths } from "../src/platform/types.js";
import { UsbError } from "../src/usb.js";

let home = "";
let savedHome: string | undefined;
let lines: string[] = [];
let spies: Array<{ mockRestore(): void }> = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pocketpet-usb-cli-"));
  savedHome = process.env.POCKETPET_HOME;
  process.env.POCKETPET_HOME = home;
  lines = [];
  const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  const error = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  spies = [log, error];
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  spies = [];
  if (savedHome === undefined) delete process.env.POCKETPET_HOME;
  else process.env.POCKETPET_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

function writeConfig(port: number): string {
  const token = randomBytes(24).toString("base64url");
  writeFileSync(
    configPath(home),
    JSON.stringify({ token, port, activePet: null, sleepAfterMinutes: 10, quietHours: null }, null, 2),
  );
  return token;
}

function makeDeps() {
  const security: PrivatePaths = {
    protectHome: vi.fn(),
    protectLogs: vi.fn(),
    protectFile: vi.fn(),
  };
  const healthy = vi.fn(async () => true);
  const resolve = vi.fn(() => "/fake/adb");
  const prepare = vi.fn(async () => ({ opened: true }));
  const watch = vi.fn(async () => {});
  return { security, healthy, resolve, prepare, watch };
}

function output(): string {
  return lines.join("\n");
}

describe("runUsb", () => {
  it("rejects unknown arguments with usage before reading config or invoking adb", async () => {
    const deps = makeDeps();

    const code = await runUsb(["--unknown"], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      prepare: deps.prepare,
      watch: deps.watch,
    });

    expect(code).toBe(2);
    expect(output()).toContain("usage: pocketpet usb [--watch]");
    expect(deps.security.protectHome).not.toHaveBeenCalled();
    expect(deps.healthy).not.toHaveBeenCalled();
    expect(deps.resolve).not.toHaveBeenCalled();
  });

  it("rejects port 0 before health or adb and never prints the token", async () => {
    const token = writeConfig(0);
    const deps = makeDeps();

    const code = await runUsb([], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      prepare: deps.prepare,
    });

    expect(code).toBe(1);
    expect(output()).toMatch(/fixed.*port|port.*greater than 0/i);
    expect(output().includes(token)).toBe(false);
    expect(deps.healthy).not.toHaveBeenCalled();
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.prepare).not.toHaveBeenCalled();
  });

  it("requires a healthy loopback bridge before resolving or invoking adb", async () => {
    const token = writeConfig(7788);
    const deps = makeDeps();
    deps.healthy.mockResolvedValue(false);

    const code = await runUsb([], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      prepare: deps.prepare,
    });

    expect(code).toBe(1);
    expect(output()).toMatch(/bridge.*health|healthy.*bridge|not healthy/i);
    expect(output().includes(token)).toBe(false);
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.prepare).not.toHaveBeenCalled();
  });

  it("hardens config, checks health, and runs one-shot pairing with token-free output", async () => {
    const token = writeConfig(7788);
    const deps = makeDeps();

    const code = await runUsb([], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      prepare: deps.prepare,
    });

    expect(code).toBe(0);
    expect(deps.security.protectFile).toHaveBeenCalledWith(configPath(home));
    expect(deps.healthy).toHaveBeenCalledWith(7788);
    expect(deps.healthy.mock.invocationCallOrder[0]! < deps.resolve.mock.invocationCallOrder[0]!).toBe(true);
    expect(deps.prepare).toHaveBeenCalledTimes(1);
    const call = deps.prepare.mock.calls[0]!;
    expect(call[0]).toBe(7788);
    expect(call[1] === token).toBe(true);
    expect((call[2] as { adb: string }).adb).toBe("/fake/adb");
    expect(output()).toMatch(/USB pairing ready/i);
    expect(output().includes(token)).toBe(false);
    expect(output().includes("http://")).toBe(false);
    expect(output().includes("?token=")).toBe(false);
  });

  it("prints a token-free Setup fallback when the phone page cannot be opened", async () => {
    const token = writeConfig(7788);
    const deps = makeDeps();
    deps.prepare.mockResolvedValue({ opened: false });

    const code = await runUsb([], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      prepare: deps.prepare,
    });

    expect(code).toBe(0);
    expect(output()).toMatch(/reverse mapping applied/i);
    expect(output()).toMatch(/Setup Pair card/i);
    expect(output().includes(token)).toBe(false);
    expect(output().includes("http://")).toBe(false);
  });

  it("runs the opt-in foreground watcher with an abort signal and token-free status", async () => {
    const token = writeConfig(7788);
    const deps = makeDeps();
    const beforeSigint = process.listenerCount("SIGINT");
    const beforeSigterm = process.listenerCount("SIGTERM");

    const code = await runUsb(["--watch"], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      watch: deps.watch,
    });

    expect(code).toBe(0);
    expect(deps.watch).toHaveBeenCalledTimes(1);
    const call = deps.watch.mock.calls[0]!;
    expect(call[0]).toBe(7788);
    expect(call[1] === token).toBe(true);
    expect((call[2] as { signal?: AbortSignal }).signal).toBeInstanceOf(AbortSignal);
    expect(output()).toMatch(/Watching USB pairing/i);
    expect(output().includes(token)).toBe(false);
    expect(output().includes("http://")).toBe(false);
    expect(process.listenerCount("SIGINT")).toBe(beforeSigint);
    expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm);
  });

  it("prints the safe missing-adb hint without invoking pairing", async () => {
    const token = writeConfig(7788);
    const deps = makeDeps();
    deps.resolve.mockImplementation(() => {
      throw new UsbError("adb was not found. Install Android platform-tools with your system package manager.");
    });

    const code = await runUsb([], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      prepare: deps.prepare,
    });

    expect(code).toBe(1);
    expect(output()).toMatch(/adb was not found/i);
    expect(output().includes(token)).toBe(false);
    expect(deps.prepare).not.toHaveBeenCalled();
  });

  it("prints the safe device-selection hint if the watcher fails", async () => {
    const token = writeConfig(7788);
    const deps = makeDeps();
    deps.watch.mockRejectedValue(new UsbError("Multiple Android devices are connected. Connect one device or select one with ANDROID_SERIAL."));

    const code = await runUsb(["--watch"], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      watch: deps.watch,
    });

    expect(code).toBe(1);
    expect(output()).toContain("ANDROID_SERIAL");
    expect(output().includes(token)).toBe(false);
  });

  it("does not echo an unexpected injected error that could contain the token", async () => {
    const token = writeConfig(7788);
    const deps = makeDeps();
    deps.prepare.mockRejectedValue(new Error(`unexpected failure ${token}`));

    const code = await runUsb([], {
      env: {},
      security: deps.security,
      healthy: deps.healthy,
      resolveAdb: deps.resolve,
      prepare: deps.prepare,
    });

    expect(code).toBe(1);
    expect(output()).toMatch(/USB pairing failed/i);
    expect(output().includes(token)).toBe(false);
    expect(output().includes("unexpected failure")).toBe(false);
  });
});

describe("main usb routing", () => {
  it("routes pocketpet usb and includes it in top-level usage", async () => {
    const code = await main(["usb", "--unknown"]);
    expect(code).toBe(2);
    expect(output()).toContain("usage: pocketpet usb [--watch]");

    lines = [];
    const unknownCode = await main(["unknown-command"]);
    expect(unknownCode).toBe(2);
    expect(output()).toContain("usb [--watch]");
  });
});
