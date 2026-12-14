# Release Readiness – Gate 3 Release Closure

**Branch:** `feature/reliable-playback`  
**Date:** 2026-12-14  
**Feature Freeze:** Yes – no new product features in RC WPs  
**Deploy / push / mm2:** **Not performed**

## Verdict

| Gate                            | Status                                                                 |
| ------------------------------- | ---------------------------------------------------------------------- |
| Gate 3 Release Closure (dev PC) | **Ready for Gate 4 approval discussion** with documented residuals     |
| Gate 3 “fully closed on mm2”    | **No** – IR11, Pi metrics, live Synology, live MagicMirror socket open |
| Production deploy               | **Blocked** until Gate 4 explicit approval                             |

## Release Closure work packages

| WP  | Topic                         | Commit      | Result                                               |
| --- | ----------------------------- | ----------- | ---------------------------------------------------- |
| 1   | Clear 46 legacy unit failures | `d5e3816`   | **Done** – allowlist 0                               |
| 2   | IR46–IR49                     | `ace8a5a`   | **Blocked** – IDs undefined; see IR46_IR49_STATUS.md |
| 3   | F23 metadata write races      | `e736ee1`   | **Done**                                             |
| 4   | Integration E2E S01–S30       | `981a4c0`   | **Done** (synthetic)                                 |
| 5   | npm ci / tsc / rollup / jest  | `3088dfd`   | **Done** – 80 suites / 696 tests                     |
| 6   | Security audit                | _(this RC)_ | **Done** – inventory; no force-fix                   |
| 7   | IR50 deploy/rollback docs     | _(this RC)_ | **Done** – no live `rm -rf` procedure                |
| 8   | RELEASE_READINESS             | _(this RC)_ | **This document**                                    |

## Toolchain evidence (dev PC)

| Check           | Result                               |
| --------------- | ------------------------------------ |
| `npm ci`        | Pass (982 packages)                  |
| `tsc --noEmit`  | Pass                                 |
| `rollup -c`     | Pass (`node_helper.js` produced)     |
| Jest full suite | Pass – 696/696                       |
| `test:report`   | Pass – 0 unexpected / 0 known legacy |

## Security

- Code: F20 disabled, F23 locked, F27 redaction, IR35 isolation.
- `npm audit`: 42 findings; prod-relevant axios/sharp/exiftool-vendored high; critical in `cross-spawn` (tooling). No `audit fix --force` under freeze. Details: [SECURITY_AUDIT.md](SECURITY_AUDIT.md).

## Must remain open (do not wave)

1. **IR11** – Operator maps productive mm2 build ↔ baseline commit.
2. **IR46–IR49** – Definitions never supplied; blocked pending review text.
3. **Raspberry Pi** IR42 – SD write / heap / wear on device.
4. **Live Synology** validation (explicitly out of RC scope).
5. **Live MagicMirror socket** on mm2 (synthetic FE ACK only).
6. **Dependency upgrades** (axios / sharp majors) – Gate 4 hygiene.
7. **Gate 4 approval** before any mm2 install.

## Operator checklist before Gate 4 deploy

- [ ] IR11 mapping recorded
- [ ] Backup strategy rehearsed using [DEPLOYMENT.md](DEPLOYMENT.md) + [ROLLBACK.md](ROLLBACK.md) (IR50)
- [ ] `.env` / `img_cache` / `photo_metadata.json` / `data/` preservation confirmed
- [ ] ARM64 `npm ci` plan on-device (no Windows `node_modules` copy)
- [ ] Acknowledge remaining npm audit residual risk
- [ ] Explicit Gate 4 written approval

## Safety honored this RC

No real Synology credentials, no production MagicMirror edits, no `git push`, no mm2 deploy.
