# Gate 3 Review – Final Correctness, Hardening & Release Readiness

**Branch:** `feature/reliable-playback`  
**Verdict:** **NOT CLOSED** – mandatory acceptance criteria remain open (see below).  
**Date:** 2026-12-14  
**Environment:** Windows 10 / Node 22.24.0 portable (not Raspberry Pi `mm2`, not a real Synology).

## Commits (Gate 3 packages)

| Package | Commit        | Scope                                           |
| ------- | ------------- | ----------------------------------------------- |
| A       | `41df05e`     | IR32/34/35/36/45 persistence + isolation        |
| B       | `2bba71a`     | IR33/37/38/39/40/44 offline + controller        |
| C       | `c7d7034`     | IR17/22/41 catalog + deterministic order        |
| D       | `2b790f7`     | IR42/43 + F11/F21/F22/F24/F27                   |
| E       | `12ce3ec`     | Controller E2E + ImageListManager IR30 slice    |
| F       | `26591bb`     | Review / deployment / migration docs            |
| +       | _(follow-up)_ | New-photo priority + default 1h catalog refresh |

## Independently reproduced items – status

| ID        | Priority | Status         | Notes                                                                              |
| --------- | -------- | -------------- | ---------------------------------------------------------------------------------- |
| IR32      | P0       | **Fixed**      | Journal replay requires matching `sourceFingerprint`                               |
| IR33      | P0       | **Fixed**      | Cache-first `ImageProcessor.readFile` without NAS                                  |
| IR34      | P0       | **Fixed**      | Fail journal restores retries / quarantine                                         |
| IR35      | P0       | **Fixed**      | Account/share/instance fingerprint + data isolation; legacy flat `data/` preserved |
| IR36      | P0       | **Fixed**      | `reconcile` preserves source/journal/diagnostics                                   |
| IR37      | P0       | **Fixed**      | Bounded NAS recovery scheduler after failure budget                                |
| IR38      | P0       | **Fixed**      | Empty-start catalog retry + bootstrap on first complete scan                       |
| IR39      | P0       | **Fixed**      | Mismatched ACK/FAILED fully rejected                                               |
| IR40      | P0       | **Fixed**      | Transition queue + persistence block                                               |
| IR41      | P0       | **Fixed**      | Deterministic order across refresh/cycle                                           |
| IR42      | P1       | **Partial**    | Write metrics harness (Windows); not Pi SD-card measured                           |
| IR43      | P1       | **Fixed**      | Success log after ACK; event kinds                                                 |
| IR44      | P0       | **Fixed**      | Initialize single-flight                                                           |
| IR45      | P0       | **Documented** | At-least-once claims in `docs/CRASH_RECOVERY.md`                                   |
| IR17      | P0       | **Fixed**      | Total drift + coverage mismatch → inconsistent                                     |
| IR22      | P0       | **Fixed**      | album/tag/shared/all via `listBrowseItemPage`                                      |
| IR30      | P0       | **Fixed**      | RC WP1 (`d5e3816`): known-test-failures allowlist emptied; 4 legacy suites green   |
| IR11      | P0       | **Open**       | Production build ↔ baseline mapping is operator-owned                             |
| IR46–IR49 | —        | **Blocked**    | Definitions missing – see [IR46_IR49_STATUS.md](IR46_IR49_STATUS.md)               |
| IR50      | P1       | **Open**       | Deploy/rollback docs still mention unsafe `rm -rf` patterns (WP7)                  |

## Mandatory acceptance criteria

| Criterion                                    | Result                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `npm ci` successful                          | **Not re-verified in Gate 3** – Gate 2 lockfile sync assumed; operator should re-run                                                 |
| TypeScript build                             | **Pass** (`tsc --noEmit`)                                                                                                            |
| Rollup build                                 | **Not re-run in Package F** – required before Gate 4                                                                                 |
| Full green mandatory suite                   | **Fail** – 46 known legacy failures remain                                                                                           |
| Independently reproduced P0s IR32–IR41,17,22 | **Pass** (unit/regression)                                                                                                           |
| No cross-source journal                      | **Pass** (IR32)                                                                                                                      |
| Offline cache playback                       | **Pass** (IR33 regression; not live MagicMirror+NAS-off on mm2)                                                                      |
| Automatic NAS recovery                       | **Pass** (scheduler unit path; not live mm2)                                                                                         |
| Full 30-scenario controller+frontend E2E     | **Partial** – `gate3-controller.e2e.test.ts` covers core store/ACK/cycle/source; not all 30; ModuleController socket path incomplete |
| 10k/50k/100k scale                           | **Partial** – 10k simulation exists; 50k/100k not newly measured on Pi                                                               |
| Existing 22 GB cache keys                    | **Preserved** (`thumbnail_<id>_<space>`, `original_<id>_<space>`)                                                                    |
| No real NAS / no mm2 deploy / no git push    | **Honored**                                                                                                                          |

## Open acceptance criteria (must not be waved into “Gate 3 success”)

1. **IR30** – 46 stale unit tests (`SlideshowController`, `ImageProcessor`, `ModuleController`, `SynologyPhotosClient`).
2. **IR11** – Operator mapping of productive build to development baseline.
3. **F23** – Metadata DB write-queue not landed (ExifExtractor lint debt blocked commit).
4. **Full 30 E2E scenarios** + ModuleController ACK integration.
5. **Raspberry Pi** write amplification, heap, and SD wear measurements.
6. **Live Synology** validation (explicitly out of scope here; FakeSynologyNas only).
7. **Rollup + `npm ci` + `npm run test:report`** green gate before Gate 4.

## Safety

No real Synology credentials, no production MagicMirror edits, no `git push`, no mm2 deploy.
