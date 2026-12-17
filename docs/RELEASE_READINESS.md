# Release Readiness – Gate 3 Release Closure

**Branch:** `feature/reliable-playback`  
**Date:** 2026-12-14  
**Feature Freeze:** Yes – no new product features in RC WPs  
**Deploy / push / mm2:** **Not performed**

## Verdict

| Gate                      | Status                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| IR46–IR49 code            | **Fixed** on this branch and covered by regression tests through the real store and controller |
| IR50 deploy/rollback docs | **Corrected.** Sequence verified in a temp copy on the dev PC. **Not executed on mm2**         |
| Production `npm audit`    | **2 high remain** (`sharp`, `exiftool-vendored`). Both fixes are major. Not applied            |
| Mandatory tests           | **Pass** – 84 suites / 704 tests, allowlist 0, both test reports 0 unexpected                  |
| Production deploy         | **Blocked** until Gate 4 explicit approval                                                     |
| Closed on mm2             | **No** – IR11, Pi metrics, live Synology, live MagicMirror socket                              |

## Release Closure work packages

| WP  | Topic                         | Commit    | Result                                                           |
| --- | ----------------------------- | --------- | ---------------------------------------------------------------- |
| 1   | Clear 46 legacy unit failures | `d5e3816` | **Done** – allowlist 0                                           |
| 2   | IR46–IR49                     | `ace8a5a` | Superseded – definitions arrived later; see remediation          |
| 3   | F23 metadata write races      | `e736ee1` | **Done**                                                         |
| 4   | Integration E2E S01–S30       | `981a4c0` | **Done** (synthetic)                                             |
| 5   | npm ci / tsc / rollup / jest  | `3088dfd` | **Done** – 80 suites / 696 tests                                 |
| 6   | Security audit                | `1ac7a43` | **Done** – inventory; no force-fix                               |
| 7   | IR50 deploy/rollback docs     | `d96c0c9` | Superseded – that revision still had `cp -a` and rsync-over-live |
| 8   | RELEASE_READINESS             | `4b839c1` | **Done** – this document                                         |

## Blocker remediation (after `c5dd09a`)

| Finding | Commit    | Result                                                                                      |
| ------- | --------- | ------------------------------------------------------------------------------------------- |
| IR46    | `2b64462` | ACK journal restores new-photo priority fields. Idempotent replay                           |
| IR47–49 | `7d17335` | Instance isolation, empty catalog, single-flight next image                                 |
| axios   | `35ebd7c` | 1.13.2 → 1.22.0 inside `^1.7.7`. form-data 4.0.7, follow-redirects 1.16.3                   |
| IR50    | docs      | Staging swap. Definitions: [INDEPENDENT_REVIEW_FINDINGS.md](INDEPENDENT_REVIEW_FINDINGS.md) |

Definitions that authorized the work are copied in full in [INDEPENDENT_REVIEW_FINDINGS.md](INDEPENDENT_REVIEW_FINDINGS.md).

## Toolchain evidence (dev PC, this remediation)

| Check                       | Result                                                                |
| --------------------------- | --------------------------------------------------------------------- |
| `npm ci`                    | Pass – added 983 packages, audited 984                                |
| `tsc --noEmit`              | Pass                                                                  |
| `npm run build`             | Pass                                                                  |
| `npm run test:unit`         | Pass – 84 suites / 704 tests                                          |
| `npm run test:report`       | Pass – 704 passed, 0 unexpected, known legacy 0                       |
| `npm run test:report:fixed` | Pass – 704 passed, 0 unexpected                                       |
| `npm audit --omit=dev`      | Exit 1 by design – 2 high (`sharp`, `exiftool-vendored`), no critical |
| Allowlist                   | `scripts/known-test-failures.json` count remains 0                    |

Jest printed one non-failing worker teardown warning (`force exited`) after the suite had already passed. It is not an allowlisted failure and not a failed test.

`npm ci --omit=dev` was verified separately in a temporary copy: **exit 1**, `rollup` not found, because `postinstall` is `npm run build`. The working runtime sequence is `npm ci`, `npm run build`, `npm prune --omit=dev` (bundles present, rollup and typescript removed, axios/sharp/exiftool-vendored kept). That sequence was not run on `mm2`.

## Security

- Code: F20 disabled, F23 locked, F27 redaction, IR47 instance isolation.
- Production audit after the axios update: **2 high**, both major-only. Full tree: 1 critical (`cross-spawn`, tooling), 15 high, 22 moderate, 1 low (39). No `audit fix --force`. Details: [SECURITY_AUDIT.md](SECURITY_AUDIT.md).

## Must remain open (do not wave)

1. **IR11** – Operator maps productive mm2 build ↔ baseline commit.
2. **Raspberry Pi** IR42 – SD write / heap / wear on device.
3. **Live Synology** validation (explicitly out of scope; FakeSynologyNas only).
4. **Live MagicMirror socket** on mm2 (synthetic FE ACK only).
5. **sharp 0.35.6 and exiftool-vendored 39.5.0** – major upgrades, not applied.
6. **First boot of the single-NAS install** must set `PLAYBACK_MIGRATE_LEGACY_DATA=true` once if playback files still live in flat `data/`. The flag does not copy `img_cache`.
7. **Gate 4 approval** before any mm2 install. Use [DEPLOYMENT.md](DEPLOYMENT.md), not a cache-wide `cp -a`.

## Operator checklist before Gate 4 deploy

- [ ] IR11 mapping recorded
- [ ] Backup strategy rehearsed using [DEPLOYMENT.md](DEPLOYMENT.md) + [ROLLBACK.md](ROLLBACK.md) (IR50)
- [ ] `.env` / `img_cache` / `photo_metadata.json` / `data/` preservation confirmed
- [ ] On the Pi: `npm ci`, `npm run build`, tests, then `npm prune --omit=dev`. Do not use `npm ci --omit=dev` (postinstall needs Rollup)
- [ ] `PLAYBACK_MIGRATE_LEGACY_DATA=true` for the first start only, if playback files are still in flat `data/`
- [ ] Acknowledge remaining npm audit residual risk
- [ ] Explicit Gate 4 written approval

## Safety honored this RC

No real Synology credentials, no production MagicMirror edits, no `git push`, no mm2 deploy.

The paragraph above records Gate 3. A later production deployment is recorded in the next section. Gate 3 itself did not deploy to `mm2`.

## Production record after Gate 3 (IR53-PROD-01)

| Item                                        | Result                                                                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Release                                     | `v2.0.0-mm2.2-rc.1`                                                                                                                  |
| Commit                                      | `7931602e380a2a6ff4a92b200a54c7bf9cedbf11`                                                                                           |
| Host                                        | `mm2`                                                                                                                                |
| Transaction result                          | `COMMITTED`                                                                                                                          |
| Playback data, image cache, Sonos           | Preserved                                                                                                                            |
| First attempt                               | Refused in the deployment control worktree: `@babel/core` was not installed there. Staging dependencies were already present.        |
| Recovery                                    | After `npm ci` in the control worktree, recovery on `mm2` used `cp -a --reflink=auto`; the same transaction then reached `COMMITTED` |
| Productive rollback of this deployment      | **Not performed**                                                                                                                    |
| Real power-loss test                        | **Not performed**                                                                                                                    |
| `scripts/GATE5_APPROVED` in this repository | Absent                                                                                                                               |

Details and the control-worktree `npm ci` rule: [DEPLOYMENT.md](DEPLOYMENT.md).

## Known open findings

These findings stay open. This change does not investigate or modify them.

| Finding | Status                                                                                                                                                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IR52    | Open dependency-security finding. Residual production `npm audit` risk (`sharp`, `exiftool-vendored`, and related majors) remains unfixed. This change does not apply dependency upgrades or `audit fix --force`. See [SECURITY_AUDIT.md](SECURITY_AUDIT.md). |
| IR59    | Open. Jest worker handles can remain after the suite has passed. The test result and a normal process exit are reported separately. See IR53-A13 in [IR53-deployment-architecture.md](adr/IR53-deployment-architecture.md).                                   |
