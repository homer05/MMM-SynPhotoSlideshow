# Gate 2 Review – Reliable Playback MVP

**Date:** 2026-12-14  
**Branch:** `feature/reliable-playback`  
**Baseline:** `068543d` / tag `baseline-gate0`  
**Gate 0/1 docs commit:** `9c60c50`  
**Gate 2 MVP commit:** `2308866`  
**Gate 2.1 remediation:** see [GATE2_1_REVIEW.md](GATE2_1_REVIEW.md) (not fully accepted until IR30 complete)  
**No push. No production NAS / mm2 / credentials.**

## Agents used

| Role               | How                                                                      | Result                                                                         |
| ------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Lead Architect     | This session                                                             | Interfaces, integration, docs, orchestration                                   |
| Agent A (Catalog)  | Native subagent attempted → **usage limit**; Lead continued sequentially | `PhotoCatalogService`, `CatalogStore`, paging, F01–F07/F13/F19 regressions     |
| Agent B (Playback) | Native subagent attempted → **usage limit**; Lead continued sequentially | `PlaybackEngine`, `PlaybackStateStore`, migration, F02–F06/F09–F12/F15–F18/RC1 |
| Agent C (Frontend) | Native subagent attempted → **usage limit**; Lead continued sequentially | ACK/FAILED, F20 disable, socket validation, F08/F25/F26                        |
| Agent D (QA)       | Lead self-check + `scripts/gate2-diff-failures.mjs`                      | 0 unexpected failures vs known allowlist                                       |

## IR01 – Reproducible install

- Synced `package-lock.json`; aligned `babel-jest` to `^30.2.0` (Jest 30).
- **`npm ci`:** success (982 packages).
- **`tsc --noEmit`:** success.
- **`npm run build` (Rollup):** success (`node_helper.js` / module bundle).
- **Native deps (Linux ARM64 / Pi):** `sharp` and `exiftool-vendored` ship platform binaries. On ARM64, `npm ci` must run **on the Pi** (or with correct `npm_config_arch`) so optional binaries match; do not copy `node_modules` from Windows. `exifr` is pure JS. Documented also in `BASELINE_RECONCILIATION.md`.

## Implemented components

| Component                    | Path                                                         |
| ---------------------------- | ------------------------------------------------------------ |
| Shared types                 | `src/backend/playback/types.ts`                              |
| PhotoKey / cache keys        | `src/backend/playback/photoKey.ts`                           |
| DataDirectory                | `src/backend/playback/DataDirectory.ts`                      |
| PlaybackEngine               | `src/backend/playback/PlaybackEngine.ts`                     |
| PlaybackStateStore + journal | `src/backend/playback/PlaybackStateStore.ts`                 |
| LegacyTrackerMigration       | `src/backend/playback/LegacyTrackerMigration.ts`             |
| PhotoCatalogService          | `src/backend/catalog/PhotoCatalogService.ts`                 |
| CatalogStore                 | `src/backend/catalog/CatalogStore.ts`                        |
| Client page API              | `SynologyPhotosClient.listPersonalSpacePage` → `PageOutcome` |
| Session reuse                | `SynologyManager.ensureClient`                               |
| Orchestration                | `SlideshowController` reliable path                          |
| Frontend ACK                 | `ModuleController` ACK after onload+DOM                      |
| Socket validation            | `node_helper.ts`                                             |
| Config                       | `ConfigLoader` + `.env.example` new keys only                |

## Finding fix status (Gate 2 mandatory)

| Finding | Status          | Notes                                                       |
| ------- | --------------- | ----------------------------------------------------------- |
| F01     | **Fixed**       | Per-source paging + union                                   |
| F01b    | **Fixed**       | Dedupe by PhotoKey                                          |
| F02     | **Fixed**       | No batch-offset playback                                    |
| F03     | **Fixed**       | Cycle only via `startNextCycle` when complete               |
| F04     | **Fixed**       | Displayed only after ACK                                    |
| F05     | **Fixed**       | Error 120 shrinks limit, same offset; advance by rawCount   |
| F06     | **Fixed**       | PhotoKey identity (not filename)                            |
| F07     | **Fixed**       | Only `complete` scans replace catalog                       |
| F08     | **Fixed**       | ACK after onload + DOM + token                              |
| F09     | **Fixed**       | `DataDirectory` under module `data/`; legacy paths retained |
| F10     | **Fixed**       | Single-flight `beginDisplay`                                |
| F12     | **Fixed**       | Append-only journal + atomic snapshot                       |
| F13     | **Fixed**       | `ensureClient` reuse; FILELIST without URLs/`_sid`          |
| F15     | **Fixed**       | Restore from state + journal                                |
| F16     | **Fixed**       | Double `initialize` ignored; in-flight guard                |
| F17     | **Fixed**       | `previousKey` does not consume bag                          |
| F18     | **Fixed**       | Failures never count as displayed                           |
| F19     | **Fixed**       | Repeated page / shifting album → `inconsistent`             |
| F20     | **Fixed**       | `playVideo` disabled (no shell); socket validates string    |
| RC1     | **Fixed**       | = F02+F03; 100% coverage / 0 unexpected repeats             |
| F25     | **Fixed**       | REGISTER_CONFIG double-init guard                           |
| F26     | **Fixed**       | Suspend/resume does not fake ACK                            |
| F11     | Open (Gate 3)   | Debug log overwrite polish                                  |
| IR11    | Deferred Gate 4 | Prod build `6313db5` ↔ TS source mapping                   |

## Tests

| Metric                                               | Baseline (`068543d`) | After Gate 2   |
| ---------------------------------------------------- | -------------------- | -------------- |
| Total tests                                          | 553                  | 611            |
| Passed                                               | 504                  | 562            |
| Failed                                               | 49                   | 49             |
| Unexpected vs allowlist                              | —                    | **0**          |
| Gate 2 regression/unit (catalog/playback/regression) | —                    | **51/51 pass** |

- Mandatory Gate 2 regressions run as normal `test()` (no `test.failing`).
- Historical `[EVIDENCE]` bug proofs remain in git history before this Gate 2 commit.
- Known 49 legacy failures unchanged in count; classified in `docs/BASELINE_TEST_CLASSIFICATION.md`. **No allowlist growth.**

## Coverage (synthetic)

- Catalog: 8000-photo two-person union → `complete`, 8000 unique keys.
- Playback: 200-photo and **10_000-photo** cycles → `playbackCoverage === 1`, `unexpectedRepeats === 0`.
- Quarantine: failures never increment `successfullyDisplayed`.

## Crash recovery (IR07)

Proven in `PlaybackStateStore.test.ts`:

- Corrupt trailing journal line skipped; prior ACKs kept.
- Duplicate ACK journal lines → single displayed entry (idempotent replay).
- Guaranteed claim: **at-least-once** after crash between display and journal fsync (prefer one repeat over silent loss). Not claiming exactly-once across hard power loss.

## Performance (IR10)

Windows-dev 10k cycle (`perf-10k.simulation.test.ts`):

|            |                                                 |
| ---------- | ----------------------------------------------- |
| Photos     | 10_000                                          |
| Cycle time | ~1138 ms                                        |
| Heap used  | ~63 MiB                                         |
| Platform   | **Windows development only** – not Raspberry Pi |

Pi measurements deferred to Gate 3 on-device (ARM64, SD card, 22 GB cache).

## Security

- F20: `playVideo` no-ops; does not call `exec` / shell interpolation.
- Socket: REGISTER_CONFIG / ACK / FAILED require plain objects + token string; PLAY_VIDEO requires string path then still disabled.
- No secrets in tests/docs; FakeSynologyNas only.

## Cache / metadata (IR08 / IR06)

- Cache keys unchanged: `thumbnail_<id>_<space>`, `original_<id>_<space>`.
- Image cache does not drive the playback queue.
- Legacy trackers: backup only; default **no** displayed import (`PLAYBACK_IMPORT_LEGACY_TRACKER=false`).
- `photo_metadata.json` path/behaviour preserved.

## Open risks / Gate 3 requirements

1. Fix remaining 49 stale unit tests (ImageProcessor, SlideshowController mocks, SynologyPhotosClient auth messages, ImageListManager path).
2. F11 logger append/rotate; F21 Logger MM path; F22–F27 hardening.
3. On-Pi perf + memory with 22 GB cache; journal compaction under load.
4. Optional: POST login (no password in query); richer session expiry mid-download.
5. IR11: map prod JS build `6313db5` / 2026-01-10 to local TS before Gate 4 release.
6. Long-run simulation and independent Agent E QA.

## Acceptance checklist

- [x] `npm ci`
- [x] TypeScript build
- [x] Rollup build
- [x] 100% catalog coverage (stable mocked API)
- [x] 100% playback coverage (synthetic showable catalogs)
- [x] 0 unexpected repeats / pagination ID loss / false displayed / unintended cycle resets (in new suite)
- [x] F20 fully disabled insecure path
- [x] 0 new unexpected test failures
- [x] Mandatory Gate 2 regressions green without `test.failing`
- [x] Cache keys + metadata preserved
- [ ] Stop for operator Gate 3 approval
