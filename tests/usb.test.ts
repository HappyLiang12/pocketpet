import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  prepareUsbPairing,
  resolveAdb,
  reverseMappingPresent,
  UsbError,
  watchUsbPairing,
  type UsbCommandRunner,
} from "../src/usb.js";

const secret = "usb-unit-test-secret";
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pocketpet-usb-"));
  tempDirs.push(dir);
  return dir;
}

function ok(stdout = "", stderr = "") {
  return { status: 0, stdout, stderr };
}

function deviceOutput(...serials: string[]): string {
  return ["List of devices attached", ...serials.map((serial) => `${serial}\tdevice`)].join("\n");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

describe("resolveAdb", () => {
  it("uses an existing ADB override before searching PATH", () => {
    const dir = tempDir();
    const adb = join(dir, "custom-adb");
    writeFileSync(adb, "#!/bin/sh\n");
    chmodSync(adb, 0o755);

    expect(resolveAdb({ env: { ADB: adb, PATH: "" }, platform: process.platform })).toBe(adb);
  });

  it("finds adb on PATH without installing anything", () => {
    const dir = tempDir();
    const name = process.platform === "win32" ? "adb.exe" : "adb";
    const adb = join(dir, name);
    writeFileSync(adb, "adb fixture");
    chmodSync(adb, 0o755);

    const resolved = resolveAdb({ env: { PATH: dir }, platform: process.platform });
    // Windows may return the PATHEXT spelling (adb.EXE) for the same file.
    expect(process.platform === "win32" ? resolved.toLowerCase() : resolved).toBe(
      process.platform === "win32" ? adb.toLowerCase() : adb,
    );
  });

  it.each<[NodeJS.Platform, RegExp]>([
    ["win32", /winget install Google\.PlatformTools --source winget/],
    ["darwin", /brew install android-platform-tools/],
    ["linux", /system package manager/],
  ])("returns a token-free install hint on %s when adb is missing", (platformName, hint) => {
    let message = "";
    try {
      resolveAdb({ env: { PATH: "" }, platform: platformName });
    } catch (error) {
      message = errorMessage(error);
    }

    expect(message).toMatch(hint);
    expect(message.includes(secret)).toBe(false);
  });
});

describe("prepareUsbPairing", () => {
  it("applies reverse and opens the loopback phone page through adb", async () => {
    const calls: Array<{ adb: string; args: string[] }> = [];
    const run: UsbCommandRunner = (adb, args) => {
      calls.push({ adb, args });
      return ok();
    };

    const result = await prepareUsbPairing(7788, secret, { adb: "/fake/adb", run });

    expect(result.opened).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ adb: "/fake/adb", args: ["reverse", "tcp:7788", "tcp:7788"] });
    expect(calls[1]!.adb).toBe("/fake/adb");
    expect(calls[1]!.args.slice(0, 6)).toEqual([
      "shell",
      "am",
      "start",
      "-a",
      "android.intent.action.VIEW",
      "-d",
    ]);
    expect(calls[1]!.args).toHaveLength(7);
    const prefix = "http://127.0.0.1:7788/?token=";
    const value = calls[1]!.args[6] ?? "";
    expect(value.startsWith(prefix)).toBe(true);
    expect(value.slice(prefix.length) === secret).toBe(true);
  });

  it("keeps the reverse mapping and returns a fallback when am start fails", async () => {
    const calls: string[][] = [];
    const run: UsbCommandRunner = (_adb, args) => {
      calls.push(args);
      return calls.length === 1 ? ok() : { status: 1, stdout: "", stderr: `failed ${secret}` };
    };

    const result = await prepareUsbPairing(7788, secret, { adb: "adb", run });

    expect(result.opened).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(["reverse", "tcp:7788", "tcp:7788"]);
  });

  it("reports reverse failures without echoing adb stderr or the token", async () => {
    const run: UsbCommandRunner = () => {
      throw new Error(`private adb failure ${secret}`);
    };

    let caught: unknown;
    try {
      await prepareUsbPairing(7788, secret, { adb: "adb", run });
    } catch (error) {
      caught = error;
    }

    expect(caught instanceof UsbError).toBe(true);
    const message = errorMessage(caught);
    expect(message).toMatch(/reverse mapping/i);
    expect(message.includes(secret)).toBe(false);
    expect(message.includes("private adb failure")).toBe(false);
  });
});

describe("reverseMappingPresent", () => {
  it.each<[string, boolean]>([
    ["UsbFfs tcp:7788 tcp:7788\n", true],
    ["localhost:5555 tcp:7788 tcp:7788\n", true],
    ["UsbFfs tcp:77880 tcp:7788\n", false],
    ["UsbFfs tcp:7788 tcp:7789\n", false],
    ["", false],
  ])("parses exact reverse mappings: %j", async (stdout, expected) => {
    const run: UsbCommandRunner = () => ok(stdout);
    await expect(reverseMappingPresent("adb", 7788, { run })).resolves.toBe(expected);
  });

  it("treats a failed reverse listing as missing so the watcher can retry", async () => {
    const run: UsbCommandRunner = () => ({ status: 1, stdout: "", stderr: "server restarting" });
    await expect(reverseMappingPresent("adb", 7788, { run })).resolves.toBe(false);
  });
});

describe("watchUsbPairing", () => {
  it("waits quietly when no device is connected", async () => {
    const controller = new AbortController();
    const commands: string[][] = [];
    let sleeps = 0;
    const run: UsbCommandRunner = (_adb, args) => {
      commands.push(args);
      return ok(deviceOutput());
    };
    const onStatus = vi.fn();

    await watchUsbPairing(7788, secret, {
      adb: "adb",
      run,
      env: {},
      signal: controller.signal,
      onStatus,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 2) controller.abort();
      },
    });

    expect(commands).toHaveLength(2);
    expect(commands.every((args) => args[0] === "devices")).toBe(true);
    expect(onStatus).not.toHaveBeenCalled();
  });

  it("fails with a safe selection hint when multiple devices are connected", async () => {
    const run: UsbCommandRunner = () => ok(deviceOutput("first", "second"));

    let caught: unknown;
    try {
      await watchUsbPairing(7788, secret, { adb: "adb", run, env: {} });
    } catch (error) {
      caught = error;
    }

    const message = errorMessage(caught);
    expect(message).toContain("ANDROID_SERIAL");
    expect(message.includes(secret)).toBe(false);
  });

  it("honors ANDROID_SERIAL when several devices are attached", async () => {
    const controller = new AbortController();
    const commands: string[][] = [];
    const selectedEnv: Array<string | undefined> = [];
    const run: UsbCommandRunner = (_adb, args, options) => {
      commands.push(args);
      selectedEnv.push(options?.env?.ANDROID_SERIAL);
      if (args[0] === "devices") return ok(deviceOutput("first", "second"));
      if (args[0] === "reverse" && args[1] === "--list") return ok();
      return ok();
    };

    await watchUsbPairing(7788, secret, {
      adb: "adb",
      run,
      env: { ANDROID_SERIAL: "second" },
      signal: controller.signal,
      sleep: async () => controller.abort(),
    });

    expect(commands.filter((args) => args[0] === "reverse" && args[1] !== "--list")).toHaveLength(1);
    expect(commands.filter((args) => args[0] === "shell")).toHaveLength(1);
    expect(selectedEnv.every((value) => value === "second")).toBe(true);
  });

  it("reapplies a missing mapping without reopening an already-present page", async () => {
    const controller = new AbortController();
    const commands: string[][] = [];
    const statuses: string[] = [];
    let listCalls = 0;
    let sleeps = 0;
    const run: UsbCommandRunner = (_adb, args) => {
      commands.push(args);
      if (args[0] === "devices") return ok(deviceOutput("phone"));
      if (args[0] === "reverse" && args[1] === "--list") {
        listCalls += 1;
        return ok(listCalls === 2 ? "UsbFfs tcp:7788 tcp:7788\n" : "");
      }
      return ok();
    };

    await watchUsbPairing(7788, secret, {
      adb: "adb",
      run,
      env: {},
      signal: controller.signal,
      onStatus: (message) => statuses.push(message),
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 3) controller.abort();
      },
    });

    expect(commands.filter((args) => args[0] === "reverse" && args[1] !== "--list")).toHaveLength(2);
    expect(commands.filter((args) => args[0] === "shell")).toHaveLength(2);
    expect(statuses).toHaveLength(2);
    expect(statuses.every((message) => !message.includes(secret))).toBe(true);
  });

  it("survives a transient adb devices failure while the server restarts", async () => {
    const controller = new AbortController();
    let deviceCalls = 0;
    let sleeps = 0;
    const commands: string[][] = [];
    const run: UsbCommandRunner = (_adb, args) => {
      commands.push(args);
      if (args[0] === "devices") {
        deviceCalls += 1;
        return deviceCalls === 1 ? { status: 1, stdout: "", stderr: "restarting" } : ok(deviceOutput("phone"));
      }
      if (args[0] === "reverse" && args[1] === "--list") return ok("UsbFfs tcp:7788 tcp:7788\n");
      return ok();
    };

    await watchUsbPairing(7788, secret, {
      adb: "adb",
      run,
      env: {},
      signal: controller.signal,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 2) controller.abort();
      },
    });

    expect(deviceCalls).toBe(2);
    expect(commands.filter((args) => args[0] === "shell")).toHaveLength(0);
  });

  it("does not invoke adb when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const run = vi.fn<UsbCommandRunner>(() => ok());

    await watchUsbPairing(7788, secret, { adb: "adb", run, env: {}, signal: controller.signal });

    expect(run).not.toHaveBeenCalled();
  });
});
