# Implementation Plan

## Status

| Gate                                                  | Status                                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| Gate 0 – Baseline                                     | **Done** (this branch)                                                        |
| Gate 1 – Root cause + regression tests + docs + rules | **Done** (this branch)                                                        |
| Gate 2 – Reliable Playback MVP                        | **Done** – [GATE2_REVIEW.md](GATE2_REVIEW.md)                                 |
| Gate 2.1 – Independent review remediation             | **Done (conditional)** – [GATE2_1_REVIEW.md](GATE2_1_REVIEW.md); IR30 partial |
| Gate 3 – Hardening                                    | **Blocked** – waiting for explicit operator approval                          |
| Gate 4 – Release                                      | Not started                                                                   |

## Gate 2 – Reliable Playback MVP (after approval)

### Step 0 – Lead: freeze interfaces

- Add `src/backend/playback/types.ts` and `src/backend/catalog/types.ts` as in [ARCHITECTURE.md](ARCHITECTURE.md).
- Add `DataDirectory.ts` (resolves `DATA_DIR`, documents legacy locations).
- No behaviour change yet; build must stay green for regression suite.

### Step 1 – Parallel worktrees

| Agent | Branch / worktree    | Deliverable                                                                                                                       |
| ----- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A     | `gate2/catalog`      | `PhotoCatalogService`, `CatalogStore`, typed `PageOutcome`, per-source paging, session reuse/logout, no `_sid` in items           |
| B     | `gate2/playback`     | `PlaybackEngine`, `PlaybackStateStore`, legacy tracker migration, SlideshowController orchestration (single-flight, ACK handling) |
| C     | `gate2/frontend-ack` | Tokenised DISPLAY_IMAGE, IMAGE_UPDATED after onload+DOM, IMAGE_FAILED, node_helper validation, ImageDisplayLogger append/rotate   |

Lead integrates; Agents must not edit shared interfaces.

### Step 2 – Convert regression tests

For each fixed finding: change `regressionTest` → `test`, remove/invert `[EVIDENCE]`, update `docs/TEST_REPORT.md` and `scripts/known-test-failures.json`.

### Step 3 – Acceptance for Gate 2

- `npm run test:report` → 0 unexpected failures
- `npm run test:report:fixed` → F01–F13, F19, RC1, F02–F06, F08, F10–F12 open count decreases as listed below
- Rollup build succeeds; bundle path test for `DATA_DIR` passes
- Cache keys unchanged; no production deploy

**Fixed in Gate 2:** F01, F01b, F02, F03, F04, F05, F06, F07, F08, F09, F10, F12, F13, F15, F16, F17, F18, F19, F20 (path disabled), F25, F26, RC1.  
**Gate 3:** F11 polish, F21–F24, F27, Pi performance, remaining 49 stale unit tests, long-run simulation.

## Gate 3 – Hardening

Retry/quarantine policy, performance (100k simulation, incremental cache size), security (F20 `execFile`/disable, F13 login POST, F27 no base64 logs), metadata lock (F23), Logger path (F21), metadata DB default init (F22), suspend/resume (F26), debug overlay (off by default), long-run simulation.

## Gate 4 – Release

Independent QA (Agent E), `TEST_REPORT` / `PERFORMANCE_REPORT` / `SECURITY_REVIEW` / `DEPLOYMENT` / `ROLLBACK`, README + CHANGELOG + `.env.example`. **No automatic install on `mm2`.**

## Planned file changes (Gate 2)

**New:** `src/backend/catalog/PhotoCatalogService.ts`, `CatalogStore.ts`, `src/backend/playback/PlaybackEngine.ts`, `PlaybackStateStore.ts`, `LegacyTrackerMigration.ts`, `DataDirectory.ts`, `PlaybackDiagnostics.ts`, `src/backend/playback/types.ts`.

**Modified:** `SynologyPhotosClient.ts`, `SynologyManager.ts`, `ImageListManager.ts` (reduce to sort helpers), `SlideshowController.ts`, `TimerManager.ts`, `ModuleController.ts`, `node_helper.ts`, `MMM-SynPhotoSlideshow.ts`, `ImageDisplayLogger.ts`, `ImageProcessor.ts` (typed result), `ConfigLoader.ts`, `types.ts`, `.env.example`, README, CHANGELOG.

**Unchanged:** UIBuilder layout, map/fixed-frame behaviour, cache key format, Rollup/Jest infrastructure (aside from test helpers already added).
