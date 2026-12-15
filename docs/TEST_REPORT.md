# Test Report (Gate 3)

## Distinction of evidence

| Class                    | Meaning                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| **Synthetic / mocked**   | Jest + FakeSynologyNas / injected engines; default for this branch |
| **Real Synology**        | Not run in Gate 3                                                  |
| **Raspberry Pi (`mm2`)** | Not run in Gate 3                                                  |

## Gate 3 package regression highlights

- Package A: IR32, IR34, IR35, IR36 – pass
- Package B: IR33, IR37, IR39, IR40, IR44 – pass
- Package C: IR17 total-drift, IR22 source modes, IR41 order – pass
- Package D: F11 log append, IR42 write metrics (Windows) – pass
- Package E: `gate3-controller.e2e.test.ts` (4 scenarios) – pass; ImageListManager suite green

## Known legacy failures (IR30)

`scripts/known-test-failures.json` count: **0** (RC WP1 cleared IR30).

## E2E coverage

| Suite                                  | Controllers                                 | Notes                             |
| -------------------------------------- | ------------------------------------------- | --------------------------------- |
| `gate21-reliable-playback.e2e.test.ts` | Catalog + Engine + Store                    | Large catalog / multi-cycle       |
| `gate3-controller.e2e.test.ts`         | Real `SlideshowController` ACK path + Store | Cycles, restart, ACK, isolation   |
| `gate3-scenario-matrix.e2e.test.ts`    | Controller + Engine + Store                 | **S01–S30** named matrix (RC WP4) |
| `gate3-frontend-ack.e2e.test.ts`       | ModuleController jsdom ACK/FAILED           | **FE01–FE05**                     |

See [E2E_SCENARIO_MATRIX.md](E2E_SCENARIO_MATRIX.md).

**Gap (device):** live MagicMirror socket on `mm2`; Pi SD/heap under real 50k–100k cache.

## IR46–IR49 controller and store tests

Added after the 696-test report. Count is now **704** (84 suites). Allowlist unchanged at 0.

| Test file                                                                        | What it drives                                                                                                          |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `src/regression/playback/IR46-journal-new-photo-replay.regression.test.ts`       | Real temp journal and snapshot. Replay, then the next beginDisplay is the new photo                                     |
| `src/regression/playback/IR47-instance-source-isolation.regression.test.ts`      | Two instance keys with legacy flat files, two accounts, missing/wrong/matching source fingerprint                       |
| `src/regression/frontend/IR48-empty-catalog-refresh.regression.test.ts`          | Real `SlideshowController`: photos, ACK, successful empty refresh, later refill                                         |
| `src/regression/frontend/IR49-cycle-transition-single-flight.regression.test.ts` | Real controller and engine. `commitCycleTransition` is delayed, then the original runs. Two concurrent `getNextImage()` |

S01–S30 and FE01–FE05 remain. They do not replace these four.

## Final validation (dev PC, 2026-12-14)

| Command                     | Result                                                               |
| --------------------------- | -------------------------------------------------------------------- |
| `npm ci`                    | Pass (983 packages added, 984 audited)                               |
| `npx tsc --noEmit`          | Pass                                                                 |
| `npm run build`             | Pass                                                                 |
| `npm run test:unit`         | Pass – 84 suites, 704 tests                                          |
| `npm run test:report`       | Pass – 0 unexpected, 0 known legacy                                  |
| `npm run test:report:fixed` | Pass – 0 unexpected                                                  |
| `npm audit --omit=dev`      | 2 high (`sharp`, `exiftool-vendored`). Exit 1 because findings exist |

Jest also printed a worker teardown warning (`force exited`) after the counts above. No test failed.

## Commands used (dev PC)

```powershell
$env:Path = "$env:LOCALAPPDATA\node22-portable\node-v22.24.0-win-x64;$env:Path"
npx tsc --noEmit
npx jest --testPathPatterns="IR32|IR33|IR34|IR35|IR36|IR37|IR39|IR40|IR41|IR42|IR17|IR22|F11|gate3-controller|ImageListManager.test" --no-coverage
```
