# Baseline Reconciliation (Gate 0)

**Date:** 2026-12-14  
**Branch:** `feature/reliable-playback` (from `baseline/pre-reliable-playback`)  
**Baseline commit:** `068543d` – _chore(baseline): snapshot uncommitted local work before reliable-playback redesign_  
**Previous HEAD:** `aebe039` (origin/main)  
**Tag:** `baseline-gate0`  
**No push performed.**

## Local changes secured

Uncommitted work found on `main` was committed **unchanged** (with `--no-verify` so lint-staged would not reformat the snapshot) onto `baseline/pre-reliable-playback`, then branched to `feature/reliable-playback`:

| File                                 | Change                                                                                                                                  |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/backend/ImageListManager.ts`    | Absolute tracker path via `__dirname/../..`; `ID\|path` write format (ID discarded on read); full-file verify re-read after each append |
| `src/backend/SlideshowController.ts` | Cache init before memory monitor; `ImageDisplayLogger` when `logLevel=debug`; `addImageToShown` always called                           |
| `src/backend/ImageDisplayLogger.ts`  | New (was untracked)                                                                                                                     |

These were functional changes (not CRLF-only). Index is LF; worktree is CRLF (`core.autocrlf=true`).

The historical `Redesign` branch is fully merged into `main` (`git log main..Redesign` empty).

## Toolchain

| Item                          | Result                                                                                                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node on PATH                  | Missing on the Windows dev PC                                                                                                                                               |
| Portable Node                 | `v22.24.0` (checksum-verified) under `%LOCALAPPDATA%\node22-portable\`                                                                                                      |
| npm                           | `10.9.9` (matches production intent; production reports Node 22.23.4 / npm 10.9.9)                                                                                          |
| `npm ci`                      | **Gate 2 fixed**: lockfile synced; `babel-jest@^30.2.0` aligned with Jest 30; `npm ci` succeeds (982 packages)                                                              |
| Install used (Gate 0/1)       | Was `npm install --no-save` until IR01; Gate 2 uses `npm ci`                                                                                                                |
| Native deps (Linux ARM64)     | `sharp` / `exiftool-vendored` need on-device (or arch-matched) `npm ci`; do not copy Windows `node_modules` to the Pi. `exifr` is pure JS.                                  |
| `tsc --noEmit`                | **Pass** (exit 0)                                                                                                                                                           |
| `rollup -c` (via postinstall) | **Pass** – produced `MMM-SynPhotoSlideshow.js`, `node_helper.js`, `SynPhotoSlideshow.css`                                                                                   |
| Rollup warnings               | Legacy Sass JS API; missing Node shims / unresolved `node:*`, `axios`, `sharp`, `exiftool-vendored`, `node-cache` treated as externals (expected for the UMD helper bundle) |

## Bundle path verification (`node_helper.js`)

Runtime `__dirname` = module root. Observed expressions:

| Data             | Expression in bundle                                  | Resolves on Pi to                                             |
| ---------------- | ----------------------------------------------------- | ------------------------------------------------------------- |
| `.env`           | `path.join(__dirname, '.env')`                        | `<module>/.env` (correct)                                     |
| Tracker          | `join(__dirname,'..','..')` + `filesShownTracker.txt` | `/home/pi/MagicMirror/filesShownTracker.txt`                  |
| Cache default    | `join(__dirname,'..','..','.image-cache')`            | `/home/pi/MagicMirror/.image-cache`                           |
| Metadata default | `join(__dirname,'..','..','photo_metadata.json')`     | `/home/pi/MagicMirror/photo_metadata.json`                    |
| Logger require   | `require('../../../js/logger.js')`                    | `/home/pi/js/logger.js` (wrong; always falls back to console) |

## Baseline Jest (commit `068543d`)

|        | Suites | Tests |
| ------ | ------ | ----- |
| Total  | 15     | 553   |
| Passed | 10     | 504   |
| Failed | 5      | 49    |

Comparison with previous HEAD `aebe039` (same tree without the baseline WIP): **46 failed / 507 passed**. The 3 additional failures are the ImageListManager tracker-path tests broken by the baseline commit itself.

Known failures are catalogued in [`scripts/known-test-failures.json`](../scripts/known-test-failures.json) and classified by `npm run test:report`.

### Failure buckets

| Suite                          | Failed | Category                                                                             |
| ------------------------------ | ------ | ------------------------------------------------------------------------------------ |
| `SlideshowController.test.ts`  | 20     | Stale mocks (batch API / removed `refreshImageList`) – pre-existing since 2026-01-03 |
| `ImageProcessor.test.ts`       | 12     | Callback now `(data, metadata)`; cache get/set signature changed – pre-existing      |
| `ModuleController.test.ts`     | 9      | Frontend timer/resume disabled (`backendManagesSlideshow=true`) – pre-existing       |
| `SynologyPhotosClient.test.ts` | 5      | Dual FileStation+PhotoStation login log messages – pre-existing                      |
| `ImageListManager.test.ts`     | 3      | Tracker path absolute after baseline commit                                          |

## Lint / format (check-only, no auto-fix)

| Tool                            | Result                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| ESLint                          | 82 errors, 1 warning (max-depth, unicode-regexp, unused-vars, …) across existing sources; **not introduced by Gate 0/1** |
| Prettier (`--end-of-line auto`) | 17 files diverge from style; baseline WIP files among them                                                               |

## Secrets scan

- `.env` was never committed.
- Only placeholder `SYNOLOGY_PASSWORD=password` in `docs/IMPLEMENTATION_NOTES.md`.
- No `_sid` / share-token values in git history.

## Operator checks still needed on `mm2`

See the final Gate 0/1 report. Production must not be modified; only read-only inspection of git HEAD, `.env` keys (not values), and tracker/metadata file locations.
