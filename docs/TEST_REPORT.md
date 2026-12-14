# Test Report (Gate 0 / Gate 1)

## How to run

```powershell
$env:Path = "$env:LOCALAPPDATA\node22-portable\node-v22.24.0-win-x64;$env:Path"
npm run test:unit          # full Jest (incl. legacy + regression)
npm run test:regression    # src/regression only
npm run test:report        # classified report (default mode)
npm run test:report:fixed  # shows which findings are still open
```

Classification (`scripts/test-report.mjs`):

| Class                | Meaning                                                       |
| -------------------- | ------------------------------------------------------------- |
| Known legacy failure | Listed in `scripts/known-test-failures.json` (49 at baseline) |
| Open finding         | `[REGRESSION]` still failing as expected                      |
| Fixed finding        | `[REGRESSION]` passes under `--expect-fixed`                  |
| Evidence             | `[EVIDENCE]` must pass in default mode                        |
| Unexpected           | Anything else failing → exit 1                                |

## Gate 0 baseline (`068543d`)

|        | Suites | Tests                           |
| ------ | ------ | ------------------------------- |
| Total  | 15     | 553                             |
| Passed | 10     | 504                             |
| Failed | 5      | **49** (all known / catalogued) |

Details: [BASELINE_RECONCILIATION.md](BASELINE_RECONCILIATION.md), `output/gate0/jest-baseline-summary.txt`.

## Gate 1 regression suite (`src/regression`)

### Default mode (`regressionTest` = `test.failing`)

|                       | Count                                                    |
| --------------------- | -------------------------------------------------------- |
| Suites                | 19 passed / 19                                           |
| Tests                 | **63 passed / 63**                                       |
| Open findings covered | 28 `[REGRESSION]` (expected failures → reported as pass) |
| Evidence tests        | all passing                                              |
| Fixed in Gate 1       | F28 (gitignore / cursorignore)                           |

### Expect-fixed mode (`REGRESSION_EXPECT_FIXED=1`)

|                              | Count                                     |
| ---------------------------- | ----------------------------------------- |
| Tests                        | 35 passed, **28 failed**                  |
| Failed = still-open findings | All assertion errors (no setup/TypeError) |
| F28                          | passes (hygiene fix applied)              |

## Coverage by finding

| Finding   | Suite file                                                                  | Status    |
| --------- | --------------------------------------------------------------------------- | --------- |
| F01       | `catalog/F01-multi-person-pagination`                                       | Open      |
| F01b      | `catalog/F01b-overlapping-persons`                                          | Open      |
| F02       | `playback/F02-switchToNextBatch-offset`                                     | Open      |
| F03       | `playback/F03-premature-tracker-reset`                                      | Open      |
| F04 / F18 | `playback/F04-mark-shown-before-display`                                    | Open      |
| F05       | `catalog/F05-error-120-limit-fallback`                                      | Open      |
| F06       | `catalog/F06-path-not-unique-identity` + `playback/F06-tracker-discards-id` | Open      |
| F07       | `catalog/F07-errors-look-like-empty-catalog`                                | Open      |
| F08       | `frontend/F08-early-display-ack`                                            | Open      |
| F09       | `playback/F09-runtime-data-paths`                                           | Open      |
| F10       | `playback/F10-batch-race`                                                   | Open      |
| F11       | `frontend/F11-debug-log-overwrite`                                          | Open      |
| F12       | `playback/F12-tracker-io`                                                   | Open      |
| F13       | `catalog/F13-session-lifecycle`                                             | Open      |
| F19       | `catalog/F19-offset-pagination-changing-album`                              | Open      |
| F20       | `frontend/F20-playvideo-command-injection`                                  | Open      |
| F28       | `frontend/F28-gitignore-coverage`                                           | **Fixed** |
| RC1       | `playback/RC1-batch-oscillation`                                            | Open      |

### Not yet automated as dedicated suites (still in RCA; planned Gate 2/3)

F14 (meta – this report), F15 restart mid-cycle, F16 double initialize, F17 PREVIOUS double-advance, F21 Logger path, F22 metadata DB gated on `IMAGE_CACHE_PATH`, F23 metadata write races, F24 cache size walk, F25 REGISTER_CONFIG ping-pong, F26 suspend/resume, F27 base64 console logging. Several are partially covered by existing evidence (F09/F13/F16 via initialize paths). Gate 2 will add the missing pairs before claiming them fixed.

## Infrastructure added

- `src/test-utils/synology/FakeSynologyNas.ts` – in-memory NAS + fault injection
- `src/test-utils/synology/syntheticPhotos.ts` – deterministic catalogs
- `src/test-utils/config.ts` – full `ModuleConfig` factory
- `src/test-utils/regression.ts` – `regressionTest` helper
- `scripts/known-test-failures.json`, `scripts/test-report.mjs`
