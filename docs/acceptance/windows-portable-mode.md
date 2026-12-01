# Windows Portable Mode Acceptance Record

Status: **PARTIAL**. Portable Mode install and USB TCP pairing were reported on a corporate Windows 11 machine at `25f6da2`; gates not named as passed below remain `NOT RUN`. No gate is a PASS until the named real-machine evidence is recorded.

- Design: `docs/superpowers/specs/2026-11-24-pocketpet-portable-mode-design.md`
- Parent Windows support: `docs/acceptance/windows-support.md`
- Scope: Windows 10 22H2 x64 and Windows 11 x64; per-user Startup; no UAC, no Task Scheduler, no firewall rules, no `.local`; IP or USB pairing. Android USB uses `adb reverse`. iPhone wireless without admin is not claimed.

## Why this exists

The Windows service requires an administrator for the Task Scheduler task and Private firewall rules. A standard user without administrator credentials cannot complete that setup. Portable Mode uses a per-user Startup entry so the bridge starts after logon without elevation. It cannot provide `.local` or firewall-backed LAN access; IP (when Windows permits it) and USB remain the pairing paths.

A standard-user `pocketpet service install` also previously waited indefinitely at the UAC credential prompt. The implementation now bounds that wait and points the user at Portable Mode; the real-machine timeout behavior is still part of this record.

## Gates

| # | Gate | Environment | Result | Evidence |
| ---: | --- | --- | --- | --- |
| 1 | `pocketpet startup install` succeeds as a standard user with no UAC, writes the token-free Startup entry and launcher, and adds no firewall rules | Windows 10/11 standard user | PARTIAL (reported) | Corporate Win11 report at `25f6da2`; no raw command log attached |
| 2 | Sign out/in starts the bridge with no console and no UAC; bridge health is up; service status is not required | Windows 10/11 standard user | NOT RUN | User reports logon start; explicit sign-out/in gate still pending |
| 3 | Phone pairing works over IP when Windows permits it or over USB `adb reverse`; `.local` is not advertised | Windows 10/11 standard user, Android | PARTIAL (reported) | USB reverse + `netstat` via adb/node; phone visual still NOT RUN; IP blocked by corporate VLAN |
| 4 | `pocketpet startup status` and `uninstall` are accurate; uninstall removes only the Startup entry and launcher and keeps config/logs | Windows 10/11 standard user | NOT RUN | Cleanup half not yet verified on the corporate machine |
| 5 | Portable Mode refuses while the Task Scheduler service is installed; `service install` no longer hangs and directs a no-admin user to Portable Mode | Windows 10/11 standard user with no admin token | NOT RUN | Service timeout/refusal not retested after `25f6da2` |
| 6 | macOS unit/typecheck/build/E2E, Windows unit/build/typecheck/E2E, and the Windows integration smoke remain green | PR CI | PASS | CI run 45397955733: both jobs green; 499 unit tests, build/typecheck/E2E, Windows integration smoke |
| 7 | Corporate standard-user real-machine run with the user's actual account | Corporate Windows machine | PARTIAL | Corporate Win11 report at `25f6da2`; see section below |
| 8 | `pocketpet usb` / `pocketpet usb --watch` applies reverse, opens the phone page, and restores after replug/PC Suite adb restart | Corporate Windows + Android USB | NOT RUN | New helper gate; requires real-machine test |

## Reported corporate Windows 11 evidence (2026-11-25, `25f6da2`)

The user reported this run from a corporate Windows 11 laptop using a standard account without a local-Administrators token. It is attributed evidence, not a raw command log.

- `pocketpet startup install` created the per-user Startup `.vbs` and `bridge-portable.ps1`; no admin, no firewall rule, and no `.local`.
- The user reports the bridge auto-starts at logon. The formal sign-out/in gate remains NOT RUN until they explicitly confirm the sign-out/in cycle.
- Hooks: 12 pre-existing Qoder hook entries had produced 778 `ECONNREFUSED 127.0.0.1:7788` lines while the bridge was down. After startup, `/api/state` showed live sessions. The hooks were not broken; this is execution evidence, not phone-visual proof.
- The corporate WiFi could not route to the computer's wired VLAN. The Windows firewall was disabled and the listener was `0.0.0.0`, so IP pairing failed at routing, not at a PocketPet firewall rule.
- USB: Android platform-tools was installed after consent with `winget install Google.PlatformTools --source winget`; `adb reverse` and `am start` opened the pairing URL (token read locally). `netstat` showed the established `127.0.0.1:7788` connection carried by adb and served by the node bridge. Phone clock/pet visual confirmation remains NOT RUN.
- `pocketpet startup uninstall` cleanup and the 30-second `service install` timeout were not retested. The new `pocketpet usb` helper has not yet been tested on the corporate machine.
- A TLS-inspecting corporate proxy required exporting the real CA chain and using `git -c http.sslCAInfo=...`; not a PocketPet code failure. Do not disable TLS verification globally.

## Evidence rules

- Never record the pairing token, a tokenized URL, a QR image, or the full user profile path.
- `PASS` requires the named command/file/health evidence; a unit test or CI pass is not a substitute for gates 1-5 and 7.
- `.local` is explicitly out of scope in Portable Mode. A system-resolver answer is not evidence of the bridge's `.local` advertisement.
- A blocked Startup policy is a documented corporate limitation, not a PASS; foreground `pocketpet up --no-service` remains the fallback.

## Sign-off

| Field | Value |
| --- | --- |
| Commit under test | |
| Windows edition/build/architecture | |
| Account type | standard user, no administrator token |
| Node / PowerShell | |
| Phone model / browser | |
| CI run URL | |
| Tester and date | |
