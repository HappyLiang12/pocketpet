import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { extname, isAbsolute, join, resolve as resolvePath } from "node:path";
import type { CommandResult } from "./platform/types.js";

const ADB_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 1000;

export type UsbCommandOptions = {
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
};

export type UsbCommandRunner = (
  adb: string,
  args: string[],
  options?: UsbCommandOptions,
) => CommandResult | Promise<CommandResult>;

export type UsbCommandDeps = {
  run?: UsbCommandRunner;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
};

export type UsbDeps = UsbCommandDeps & {
  adb: string;
  /** Foreground poll hook; tests can advance time without real delays. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  pollIntervalMs?: number;
  /** Receives fixed, token-free status messages only. */
  onStatus?: (message: string) => void;
};

export type ResolveAdbDeps = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
};

export type UsbPreparationResult = { opened: boolean };

/** All messages produced by this module are fixed and contain no adb output. */
export class UsbError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsbError";
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function wasAborted(deps: UsbCommandDeps, error?: unknown): boolean {
  return Boolean(deps.signal?.aborted) || isAbortError(error);
}

function defaultCommandRunner(adb: string, args: string[], options: UsbCommandOptions = {}): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      adb,
      args,
      {
        encoding: "utf8",
        env: options.env ?? process.env,
        signal: options.signal,
        timeout: ADB_TIMEOUT_MS,
        maxBuffer: 1_000_000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error && isAbortError(error)) {
          resolve({ status: 1, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
          return;
        }
        const status = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        // stdout/stderr stay inside the process. adb stderr can contain the
        // tokenized phone URL, so callers only receive fixed status messages.
        resolve({ status, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

async function runAdb(adb: string, args: string[], deps: UsbCommandDeps): Promise<CommandResult> {
  try {
    return await (deps.run ?? defaultCommandRunner)(adb, args, { signal: deps.signal, env: deps.env });
  } catch (error) {
    if (wasAborted(deps, error)) throw error;
    throw new UsbError("The adb command failed. Check that adb can access the connected phone.");
  }
}

function executableNames(name: string, platformName: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platformName !== "win32") return [name];
  const pathExt = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean);
  const extension = extname(name).toLowerCase();
  if (extension && pathExt.some((value) => value.toLowerCase() === extension)) return [name];
  return [name, ...pathExt.map((value) => `${name}${value}`)];
}

function isExecutableFile(path: string, platformName: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, platformName === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string, env: NodeJS.ProcessEnv, platformName: NodeJS.Platform): string | null {
  const separator = platformName === "win32" ? ";" : ":";
  for (const directory of (env.PATH ?? "").split(separator)) {
    if (!directory) continue;
    for (const candidateName of executableNames(name, platformName, env)) {
      const candidate = join(directory, candidateName);
      if (isExecutableFile(candidate, platformName)) return resolvePath(candidate);
    }
  }
  return null;
}

function resolveOverride(override: string, env: NodeJS.ProcessEnv, platformName: NodeJS.Platform): string | null {
  if (!override.includes("/") && !override.includes("\\") && !isAbsolute(override)) {
    return findOnPath(override, env, platformName);
  }
  for (const candidateName of executableNames(override, platformName, env)) {
    const candidate = isAbsolute(override) ? override : resolvePath(override);
    const withExtension = candidateName === override ? candidate : `${candidate}${candidateName.slice(override.length)}`;
    if (isExecutableFile(withExtension, platformName)) return withExtension;
  }
  return null;
}

function missingAdbMessage(platformName: NodeJS.Platform): string {
  if (platformName === "win32") {
    return "adb was not found. Install Android platform-tools with `winget install Google.PlatformTools --source winget`, then retry.";
  }
  if (platformName === "darwin") {
    return "adb was not found. Install Android platform-tools with `brew install android-platform-tools`, then retry.";
  }
  return "adb was not found. Install adb/Android platform-tools with your system package manager, then retry.";
}

/** Resolve an existing adb from ADB or PATH. This function never installs software. */
export function resolveAdb(deps: ResolveAdbDeps = {}): string {
  const env = deps.env ?? process.env;
  const platformName = deps.platform ?? process.platform;
  const override = env.ADB?.trim();
  if (override) {
    const resolved = resolveOverride(override, env, platformName);
    if (resolved) return resolved;
  }
  const found = findOnPath("adb", env, platformName);
  if (found) return found;
  throw new UsbError(missingAdbMessage(platformName));
}

function assertFixedPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UsbError("USB pairing requires a fixed port greater than 0 (1-65535).");
  }
}

/** Apply the reverse mapping, then ask the paired phone to open the protected page. */
export async function prepareUsbPairing(
  port: number,
  token: string,
  deps: UsbDeps,
): Promise<UsbPreparationResult> {
  assertFixedPort(port);
  let reverse: CommandResult;
  try {
    reverse = await runAdb(deps.adb, ["reverse", `tcp:${port}`, `tcp:${port}`], deps);
  } catch (error) {
    if (wasAborted(deps, error)) throw error;
    throw new UsbError("Could not apply the USB reverse mapping. Check that adb can access one authorized phone.");
  }
  if (reverse.status !== 0) {
    throw new UsbError("Could not apply the USB reverse mapping. Check that adb can access one authorized phone.");
  }

  const phoneUrl = `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;
  try {
    const opened = await runAdb(
      deps.adb,
      ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", phoneUrl],
      deps,
    );
    return { opened: opened.status === 0 };
  } catch (error) {
    if (wasAborted(deps, error)) throw error;
    return { opened: false };
  }
}

function reverseListContains(stdout: string, port: number): boolean {
  const mapping = `tcp:${port}`;
  return stdout.split(/\r?\n/).some((line) => {
    const fields = line.trim().split(/\s+/);
    return fields.some((field, index) => field === mapping && fields[index + 1] === mapping);
  });
}

/** Parse `adb reverse --list`; transport/device prefixes are allowed. */
export async function reverseMappingPresent(
  adb: string,
  port: number,
  deps: UsbCommandDeps = {},
): Promise<boolean> {
  assertFixedPort(port);
  try {
    const result = await runAdb(adb, ["reverse", "--list"], deps);
    return result.status === 0 && reverseListContains(result.stdout, port);
  } catch (error) {
    if (wasAborted(deps, error)) throw error;
    return false;
  }
}

function deviceSerials(stdout: string): string[] {
  const serials: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [serial, state] = line.trim().split(/\s+/);
    if (serial && state === "device") serials.push(serial);
  }
  return serials;
}

function selectedSerials(stdout: string, deps: UsbCommandDeps): string[] {
  const serials = deviceSerials(stdout);
  const selected = deps.env?.ANDROID_SERIAL?.trim();
  if (selected) return serials.includes(selected) ? [selected] : [];
  if (serials.length > 1) {
    throw new UsbError("Multiple Android devices are connected. Connect one device or select one with ANDROID_SERIAL.");
  }
  return serials;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Opt-in foreground loop. A missing mapping is restored after a replug or adb
 * server restart; an existing mapping is left alone so the page is not reopened.
 */
export async function watchUsbPairing(port: number, token: string, deps: UsbDeps): Promise<void> {
  assertFixedPort(port);
  const sleep = deps.sleep ?? sleepWithSignal;
  const intervalMs = Math.max(1, deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);

  while (!deps.signal?.aborted) {
    let devices: CommandResult | null = null;
    try {
      devices = await runAdb(deps.adb, ["devices"], deps);
    } catch (error) {
      if (wasAborted(deps, error)) return;
      // A PC Suite adb-server restart can briefly fail this probe. Stay quiet
      // and retry on the next foreground iteration.
    }

    if (devices?.status === 0 && !deps.signal?.aborted) {
      const serials = selectedSerials(devices.stdout, deps);
      if (serials.length === 1) {
        const present = await reverseMappingPresent(deps.adb, port, deps);
        if (!present && !deps.signal?.aborted) {
          try {
            const result = await prepareUsbPairing(port, token, deps);
            deps.onStatus?.(
              result.opened
                ? "USB pairing restored."
                : "USB reverse mapping restored. Open the phone page from the Setup Pair card.",
            );
          } catch (error) {
            if (wasAborted(deps, error)) return;
            deps.onStatus?.("USB pairing is not ready yet; retrying.");
          }
        }
      }
    }

    if (deps.signal?.aborted) return;
    await sleep(intervalMs, deps.signal);
  }
}
