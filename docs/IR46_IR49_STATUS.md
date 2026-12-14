# IR46–IR49 – Status

**Date:** 2026-12-14  
**Branch:** `feature/reliable-playback`  
**Verdict:** **Fixed in code and regression tests.** Definitions are in [INDEPENDENT_REVIEW_FINDINGS.md](INDEPENDENT_REVIEW_FINDINGS.md).

| ID   | Priority | Commit    | Result                                                                 |
| ---- | -------- | --------- | ---------------------------------------------------------------------- |
| IR46 | Medium   | `2b64462` | Journal replay restores new-photo counters, keys and history          |
| IR47 | High     | `7d17335` | Instance directories stay distinct; catalogs need a source fingerprint |
| IR48 | High     | `7d17335` | A successful empty catalog clears pending and a later refill resumes  |
| IR49 | High     | `7d17335` | The next-image slot is reserved before the cycle-transition await     |

IR50 is the deployment procedure, not one of these four code findings. See [DEPLOYMENT.md](DEPLOYMENT.md).

## Tests

| Finding | File                                                                                          | Interface                                                                 |
| ------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| IR46    | `src/regression/playback/IR46-journal-new-photo-replay.regression.test.ts`                    | Real temp playback files, store `load()`                                  |
| IR47    | `src/regression/playback/IR47-instance-source-isolation.regression.test.ts`                   | Real temp data dirs, two instance keys, two accounts, catalog fingerprints |
| IR48    | `src/regression/frontend/IR48-empty-catalog-refresh.regression.test.ts`                       | Real `SlideshowController` refresh, ACK, empty scan, refill               |
| IR49    | `src/regression/frontend/IR49-cycle-transition-single-flight.regression.test.ts`              | Real controller and engine; delayed real `commitCycleTransition`          |

The IR49 test does not replace the cycle transition with a fake state change. It delays the store method and then calls the original.

## Operator note for the single-NAS install

IR47 does not move `img_cache`. Playback files that today sit directly in `data/` are copied into `data/instances/<instanceKey>/` only when `PLAYBACK_MIGRATE_LEGACY_DATA=true` (once). The flag is documented in `.env.example` and in [DEPLOYMENT.md](DEPLOYMENT.md). Default is off, so a restart does not silently merge two instances.

## Still outside these findings

| Item                                      | Where                         |
| ----------------------------------------- | ----------------------------- |
| Production build ↔ baseline commit       | IR11 (operator)               |
| Pi SD / heap                              | IR42                          |
| Live Synology and live MagicMirror socket | Not run                       |
| sharp / exiftool-vendored major upgrades  | [SECURITY_AUDIT.md](SECURITY_AUDIT.md) |
