# Test Report

## How to run

```powershell
$env:Path = "$env:LOCALAPPDATA\node22-portable\node-v22.24.0-win-x64;$env:Path"
npm ci
npx tsc --noEmit
npm run build
npx jest                     # full suite
npx jest src/regression src/backend/catalog src/backend/playback
npm run test:report          # classified report when available
```

## Gate 2.1 results (2026-12-14)

See [GATE2_1_REVIEW.md](GATE2_1_REVIEW.md).

- P0 persistence / ACK / catalog paging findings IR12–IR21, IR23–IR29, IR31: **fixed** with regression tests.
- IR22 album/tag/share on reliable path: **partial** (refuses silent empty).
- IR30 full green suite: **partial** (49 known allowlisted failures remain; 0 unexpected target).
- E2E: overlapping catalog + mid restart + cycle-2 journal isolation; 10k FS persistence (`journalBytes≈917KiB`, `stateBytes≈180KiB` on Windows-dev).

## Gate 2 results (2026-12-14)

| Metric                                   | Baseline `068543d` | Gate 2         |
| ---------------------------------------- | ------------------ | -------------- |
| Total tests                              | 553                | 611            |
| Passed                                   | 504                | 562            |
| Failed                                   | 49                 | 49             |
| Unexpected vs `known-test-failures.json` | —                  | **0**          |
| Catalog/playback/regression focused      | —                  | **51/51 pass** |
| `npm ci` / `tsc` / Rollup                | ci failed          | **all pass**   |

IR03 classification of the 49 baseline failures: [BASELINE_TEST_CLASSIFICATION.md](BASELINE_TEST_CLASSIFICATION.md).  
Gate 2 detail: [GATE2_REVIEW.md](GATE2_REVIEW.md).

### Gate 2 mandatory findings (normal `test()`, no `test.failing`)

| Finding                                            | Status                                     |
| -------------------------------------------------- | ------------------------------------------ |
| F01, F01b, F05, F06, F07, F13, F19                 | Fixed                                      |
| F02, F03, F04, F06-pb, F09, F10, F12, F15–F18, RC1 | Fixed                                      |
| F08, F20, F25, F26                                 | Fixed                                      |
| F11                                                | Still open (evidence + regression.failing) |

### IR10 10k simulation (Windows-dev)

`{"platform":"windows-dev","photos":10000,"cycleMs":~1138,"heapUsedMb":~63}` — not a Pi measurement.

## Gate 0 baseline (`068543d`)

|        | Suites | Tests                           |
| ------ | ------ | ------------------------------- |
| Total  | 15     | 553                             |
| Passed | 10     | 504                             |
| Failed | 5      | **49** (all known / catalogued) |

## Gate 1 regression suite (historical)

At Gate 1 close, regressions used `regressionTest` (= `test.failing`) with `[EVIDENCE]` of the bugs. Gate 2 converted mandatory findings to positive invariant tests; evidence of the original defects remains in git history.
