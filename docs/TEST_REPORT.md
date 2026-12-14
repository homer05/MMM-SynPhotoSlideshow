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

## Commands used (dev PC)

```powershell
$env:Path = "$env:LOCALAPPDATA\node22-portable\node-v22.24.0-win-x64;$env:Path"
npx tsc --noEmit
npx jest --testPathPatterns="IR32|IR33|IR34|IR35|IR36|IR37|IR39|IR40|IR41|IR42|IR17|IR22|F11|gate3-controller|ImageListManager.test" --no-coverage
```
