# PocketPet USB Pairing Helper Design

Date: 2026-11-25
Status: approved follow-up; implementation branch `feat/usb-pairing`

## Goal

Make Android USB pairing a single, repeatable command instead of a remembered `adb reverse` sequence, and document the measured corporate Windows 11 environment.

## Scope

- `pocketpet usb`: find an existing adb, apply `adb reverse tcp:<port> tcp:<port>`, and open the protected phone page through `adb shell am start`.
- `pocketpet usb --watch`: opt-in foreground loop that restores the mapping after a cable replug or a PC Suite adb-server restart. It does not reopen an already-present page and exits on SIGINT/SIGTERM.
- No admin, no Windows service, no firewall rule, no `.local`, no cloud relay, and no automatic package installation.
- The token is read from the protected config and passed only to the local adb connection. Normal output, tests, docs, and logs never contain the token or tokenized URL.
- The Setup Pair card exposes copyable `pocketpet usb` and `pocketpet usb --watch` commands plus the raw reverse command.
- README/README.zh-Hans, SECURITY, and the Windows Portable Mode acceptance record document corporate proxy/TLS, winget platform-tools, VLAN routing, adb-server restarts, and the user's Win11 evidence.

## Behavior

- adb resolution uses `ADB` or PATH; missing adb fails with a token-free install hint for Windows/macOS/Linux.
- Requires a fixed configured port in 1-65535 and a healthy loopback bridge before invoking adb.
- `--watch` detects no device quietly, requires one selected device (honors `ANDROID_SERIAL`), and reuses the idempotent reverse mapping.
- Errors are fixed, token-free messages; adb stdout/stderr is not echoed.
- The watcher is user-level and foreground only; Portable Mode does not auto-start it.

## Non-goals

- Admin service, firewall rules, `.local`, iPhone wireless, cloud tunnels, or automatic adb installation.
- Keeping a watcher alive without a user-started terminal.
- Changing the bridge token/cookie/`/setup` security model.

## Acceptance

- Unit tests for adb resolution, one-shot reverse/open, exact reverse-list parsing, watch retry/replug behavior, device selection, abort, CLI health/port/error output, and setup copy targets.
- macOS + Windows CI and full local build/typecheck/E2E.
- Real corporate Win11 `pocketpet usb`/`--watch` test remains NOT RUN until the user records it in `docs/acceptance/windows-portable-mode.md`.
