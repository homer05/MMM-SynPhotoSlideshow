# Gate 2.1 Review – Independent Review Remediation

**Date:** 2026-12-14  
**Branch:** `feature/reliable-playback`  
**Base:** Gate 2 `2308866`  
**No push. No production NAS / mm2 / credentials.**

## Agents

Native subagents were not used (Gate 2 usage limits). Lead Architect executed packages A→E **sequentially**.

## Commits

| Commit          | Package | Scope                                             |
| --------------- | ------- | ------------------------------------------------- |
| `bd90c34`       | A       | IR12, IR13, IR19, IR25                            |
| `33be1d6`       | B       | IR14, IR21, IR23, IR24, IR27, IR29                |
| `10ca5c6`       | C       | IR15, IR16, IR17, IR20, IR22, IR31 (+ IR26 order) |
| `60ffbb6`       | D       | IR18, IR28                                        |
| `*(Package E)*` | E       | E2E suite, docs, IR30 progress                    |

### Final toolchain (Gate 2.1 close)

| Check          | Result                                                           |
| -------------- | ---------------------------------------------------------------- |
| `tsc --noEmit` | Pass                                                             |
| Rollup build   | Pass                                                             |
| Full Jest      | **629** tests; **580** pass; **49** known fail; **0** unexpected |
| E2E            | 2/2 pass                                                         |

## Finding status

| ID       | Status      | Solution / proof                                                                                                                                                                                                                                                                 |
| -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **IR12** | **Fixed**   | Replay applies only `cycleId` match + `seq > journalWatermark`. `commitCycleTransition`. Test: `IR12-cross-cycle-journal-replay`.                                                                                                                                                |
| **IR13** | **Fixed**   | `recoverInFlight` on restore clears token and re-queues. Test: `IR13-stale-inflight-restore`.                                                                                                                                                                                    |
| **IR14** | **Fixed**   | Token validated before timer/`displayInFlight` changes; stale FAILED ignored; generation-guarded downloads.                                                                                                                                                                      |
| **IR15** | **Fixed**   | `scheduleCatalogRefresh`; `CATALOG_REFRESH_INTERVAL=0` disables; reconcile keeps cycle; no parallel scans while display in flight.                                                                                                                                               |
| **IR16** | **Fixed**   | `PageOutcome.rawRecordIds`; repeated-page uses raw ids. Test: `IR16-video-only-pages`.                                                                                                                                                                                           |
| **IR17** | **Fixed**   | Overlap / total-drift → `inconsistent`; prior catalog kept. **Limit:** Synology offset paging is not snapshot-isolated; silent skips without overlap cannot always be detected. Empty page alone ≠ consistency. Test: `IR17-delete-during-pagination`.                           |
| **IR18** | **Fixed**   | `unexpectedRepeats` / `failedDisplays` / `manualReshows` measured. Test: `IR18-unexpected-repeats`.                                                                                                                                                                              |
| **IR19** | **Fixed**   | Journal-first ACKs; snapshots every N (default 25); optional no `.bak`. E2E 10k: journal ~917 KiB, state ~180 KiB.                                                                                                                                                               |
| **IR20** | **Fixed**   | Offline start loads persisted catalog when `ensureClient` fails. Test: `IR20-offline-startup`.                                                                                                                                                                                   |
| **IR21** | **Fixed**   | `RetryPolicy` backoff + global failure budget; hold cycle when exhausted.                                                                                                                                                                                                        |
| **IR22** | **Partial** | Person/concept/geocoding on reliable path. Album/tag/share **not** on typed catalog path → refuse silent empty catalog. Full album/tag paging → Gate 3.                                                                                                                          |
| **IR23** | **Fixed**   | ACK only after verified DOM insert; FAILED if `imagesDiv` missing. Test: `IR23-missing-dom-no-ack`.                                                                                                                                                                              |
| **IR24** | **Fixed**   | Journal uses engine `lastDisplayed`; mismatched frontend keys logged, ignored for identity.                                                                                                                                                                                      |
| **IR25** | **Fixed**   | Migration marker + single `.bak-gate2`. Test: `IR25-idempotent-legacy-migration`.                                                                                                                                                                                                |
| **IR26** | **Fixed**   | `randomizeImageOrder=false` → ascending `synologyId` pending (not fixed RNG). Test: `IR26-deterministic-order`.                                                                                                                                                                  |
| **IR27** | **Fixed**   | `startNextCycle` avoids last==first when n≥2. Test: `IR27-cycle-boundary`.                                                                                                                                                                                                       |
| **IR28** | **Fixed**   | Frontend logs data **length** only. Download logs redact `_sid`/`SynoToken`. Test: `IR28-no-base64-logging`.                                                                                                                                                                     |
| **IR29** | **Fixed**   | `paused` flag; ACK does not start timer while paused; supersede tokens on frontend.                                                                                                                                                                                              |
| **IR30** | **Partial** | Allowlist still **49** known legacy failures (stale mocks). No allowlist growth. Some ModuleController assertions updated. Full green suite deferred – remaining suites: SlideshowController, ImageProcessor, SynologyPhotosClient, ImageListManager, residual ModuleController. |
| **IR31** | **Fixed**   | `computeSourceFingerprint` (no credentials); source change → fresh cycle.                                                                                                                                                                                                        |

## E2E results

`src/regression/e2e/gate21-reliable-playback.e2e.test.ts`:

1. Overlapping persons → 7800 unique; mid-cycle restart; full cycle coverage 100%; cycle-2 load `displayed=0`.
2. 10k cycle with real FS journal: `journalBytes≈916678`, `stateBytes≈180045` (Windows-dev).

## Toolchain

- `npm ci` / `tsc` / Rollup: required green before Gate 2.1 close (re-verify in Package E commit).
- Unexpected failures vs allowlist: target **0**.

## Remaining for Gate 3

1. Complete IR30 (all unit suites green).
2. IR22 album/tag/share typed paging.
3. Stronger IR17 (optional second-pass scan / cursor if API allows).
4. On-Pi SD write + memory measurements.
5. IR11 prod build mapping.
6. Expand E2E to all 30 named scenarios (controller + fake frontend harness).

## Acceptance vs brief

| Criterion                                                          | Met?                  |
| ------------------------------------------------------------------ | --------------------- |
| Four independent defects (IR12–IR17 core) fixed + regression tests | **Yes**               |
| No cross-cycle journal pollution                                   | **Yes**               |
| No stale in-flight hang                                            | **Yes**               |
| Invalid ACK/FAILED side-effect free                                | **Yes**               |
| Measured repeats                                                   | **Yes**               |
| Reduced write amplification                                        | **Yes** (E2E numbers) |
| Full green suite (IR30)                                            | **No – partial**      |
| Cache/layout preserved                                             | **Yes**               |
