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

`scripts/known-test-failures.json` count: **46** (was 49).

Cleared in Gate 3:

- `ImageListManager.test.ts` tracker path assertions (3)

Still known:

- `SlideshowController.test.ts` (~20)
- `ImageProcessor.test.ts` (~12)
- `ModuleController.test.ts` (~9)
- `SynologyPhotosClient.test.ts` (~5)

Policy unchanged: allowlist may only shrink; no `test.failing` / skip for mandatory acceptance tests.

## E2E coverage

| Suite                                  | Controllers                                 | Notes                                             |
| -------------------------------------- | ------------------------------------------- | ------------------------------------------------- |
| `gate21-reliable-playback.e2e.test.ts` | Catalog + Engine + Store                    | Large catalog / multi-cycle                       |
| `gate3-controller.e2e.test.ts`         | Real `SlideshowController` ACK path + Store | Cycles, restart, mismatched ACK, source isolation |

**Gap:** full MagicMirror socket + `ModuleController` DOM ACK for all 30 named scenarios; 50k/100k scale on device.

## Commands used (dev PC)

```powershell
$env:Path = "$env:LOCALAPPDATA\node22-portable\node-v22.24.0-win-x64;$env:Path"
npx tsc --noEmit
npx jest --testPathPatterns="IR32|IR33|IR34|IR35|IR36|IR37|IR39|IR40|IR41|IR42|IR17|IR22|F11|gate3-controller|ImageListManager.test" --no-coverage
```
