# Baseline Test Failure Classification (IR03)

Source: originally 49 failures at Gate 0 baseline commit `068543d` (`scripts/known-test-failures.json`).  
Gate 3 Package E cleared the 3 `ImageListManager.test.ts` path failures → **46 remaining**.

IR03 categories used below:

| Code       | Meaning                                        |
| ---------- | ---------------------------------------------- |
| APP        | Actual application defect                      |
| STALE_TEST | Test asserts obsolete behaviour/API            |
| STALE_MOCK | Test mocks missing methods / wrong signatures  |
| INTERFACE  | Production interface changed; test not updated |
| INFRA      | Test infrastructure / environment issue        |

## Summary

| Category                 | Count             | Suites                       |
| ------------------------ | ----------------- | ---------------------------- |
| STALE_MOCK + INTERFACE   | 20                | SlideshowController.test.ts  |
| INTERFACE                | 12                | ImageProcessor.test.ts       |
| STALE_TEST               | 9                 | ModuleController.test.ts     |
| STALE_TEST / INTERFACE   | 5                 | SynologyPhotosClient.test.ts |
| INTERFACE (baseline WIP) | 3                 | ImageListManager.test.ts     |
| **APP**                  | **0** of these 49 | —                            |

None of the 49 baseline failures is classified as a pure application bug that the test correctly catches in isolation; they are all stale relative to commits since late 2025 / early 2026 (batch pagination, dual-session auth, backend-managed slideshow, metadata callback). The **application** defects are covered by the Gate 1 regression suite (`src/regression/**`), not by these 49.

## Per-suite detail

### ImageListManager.test.ts (3) — INTERFACE

Absolute tracker path after baseline `068543d`. Tests hard-code `modules/MMM-SynPhotoSlideshow/filesShownTracker.txt`.

**Gate 2 action:** Rewrite against `DataDirectory` / remove tracker assertions once `PlaybackStateStore` owns persistence.

### SynologyPhotosClient.test.ts (5) — STALE_TEST / INTERFACE

Dual FileStation + PhotoStation login; log message strings changed. Logout error path no longer calls `Log.error` the same way.

**Gate 2 action:** Update expectations when session reuse/logout is reworked (Agent A).

### ModuleController.test.ts (9) — STALE_TEST

`backendManagesSlideshow === true` disabled frontend timer / NEXT / resume paths. Tests still expect frontend-driven slideshow and `changeImageOnResume`.

**Gate 2 action:** Rewrite around display ACK / suspend-resume wiring (Agent C). Keep useful DOM/UI cases.

### SlideshowController.test.ts (20) — STALE_MOCK + INTERFACE

Mocks lack `setCurrentBatchOffset`, `areAllImagesShown`, `getCurrentCacheSize`, etc. Tests call removed `refreshImageList` / `startRefreshTimer`. One timeout from 200 ms init timer.

**Gate 2 action:** Replace with orchestration tests against catalog + playback engine + ACK. Do not delete without replacement.

### ImageProcessor.test.ts (12) — INTERFACE

Callback is now `(data, metadata)`; `ImageCache.get/set` take `(url, synologyId, spaceId)`.

**Gate 2 action:** Update assertions to new signatures; keep coverage of cache hit/miss/failure.

## Policy (Gate 2 / Gate 4)

- No silent allowlist growth (`known-test-failures.json` may only **shrink**).
- No assertion weakening to force green.
- No test deletion without a replacement that preserves the intent.
- All suites touched by Gate 2 components must pass before Gate 2 closes.
- Remaining unrelated stale suites may stay listed until Gate 3/4 but must be scheduled.
