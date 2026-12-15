# Implementation Plan

## Status

| Gate                                                  | Status                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ |
| Gate 0 – Baseline                                     | **Done** (this branch)                                                         |
| Gate 1 – Root cause + regression tests + docs + rules | **Done** (this branch)                                                         |
| Gate 2 – Reliable Playback MVP                        | **Done** – [GATE2_REVIEW.md](GATE2_REVIEW.md)                                  |
| Gate 2.1 – Independent review remediation             | **Done (conditional)** – [GATE2_1_REVIEW.md](GATE2_1_REVIEW.md); IR30 partial  |
| Gate 3 – Hardening                                    | **Executed – NOT CLOSED** – [GATE3_REVIEW.md](GATE3_REVIEW.md); IR30/IR11 open |
| Gate 4 – Release                                      | **Blocked** – needs explicit operator approval after Gate 3 open items         |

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
**Gate 3:** See [GATE3_REVIEW.md](GATE3_REVIEW.md). Done in-branch: IR17/22/32–41/43–45, F11/F21/F22/F24/F27 partial, controller E2E slice. Open: IR30 (46), IR11, F23, full 30 E2E, Pi metrics.

## Gate 3 – Hardening

Executed on `feature/reliable-playback` under FakeSynologyNas-only rules. Remaining mandatory work before declaring Gate 3 closed: IR30 cleanup, full controller/frontend E2E matrix, F23 metadata lock, Pi performance, operator IR11.

## Gate 4 – Release

Independent QA (Agent E), `TEST_REPORT` / `PERFORMANCE_REPORT` / `SECURITY_REVIEW` / `DEPLOYMENT` / `ROLLBACK`, README + CHANGELOG + `.env.example`. **No automatic install on `mm2`.**

## Planned file changes (Gate 2)

**New:** `src/backend/catalog/PhotoCatalogService.ts`, `CatalogStore.ts`, `src/backend/playback/PlaybackEngine.ts`, `PlaybackStateStore.ts`, `LegacyTrackerMigration.ts`, `DataDirectory.ts`, `PlaybackDiagnostics.ts`, `src/backend/playback/types.ts`.

**Modified:** `SynologyPhotosClient.ts`, `SynologyManager.ts`, `ImageListManager.ts` (reduce to sort helpers), `SlideshowController.ts`, `TimerManager.ts`, `ModuleController.ts`, `node_helper.ts`, `MMM-SynPhotoSlideshow.ts`, `ImageDisplayLogger.ts`, `ImageProcessor.ts` (typed result), `ConfigLoader.ts`, `types.ts`, `.env.example`, README, CHANGELOG.

**Unchanged:** UIBuilder layout, map/fixed-frame behaviour, cache key format, Rollup/Jest infrastructure (aside from test helpers already added).
