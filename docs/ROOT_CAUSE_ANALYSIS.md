# Root Cause Analysis

Verified against the local baseline (`068543d`) with automated regression + evidence tests under `src/regression/`. No finding F01–F14 was refuted. Additional findings F15–F28 from the Gate 0/1 analysis remain.

**Gate 2 status:** RC1–RC7 mandatory items listed in [GATE2_REVIEW.md](GATE2_REVIEW.md) are fixed in the new catalog ⊥ playback ⊥ ACK path. Legacy batch/`ImageListManager` code may still exist for `playbackStateEnabled=false` fallback; production default is reliable playback.

**Gate 2.1:** Independent review findings IR12–IR31 tracked in [GATE2_1_REVIEW.md](GATE2_1_REVIEW.md). Critical cross-cycle journal replay (IR12), stale in-flight (IR13), filtered-page false inconsistency (IR16), and related controller/catalog defects are fixed. Synology offset pagination remains **not** a consistent snapshot API (IR17 limit).

## Confirmed findings (with evidence)

| ID          | Summary                                                                                   | Evidence test (key number)                                |
| ----------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **F01**     | Shared offset + merge + `slice(batch)` before dedupe loses photos across persons          | 2×4000 → only 5000 reachable; 3000 of person A lost       |
| **F01b**    | Overlap + different sizes                                                                 | 5400 unique → 4600 reachable; first batch shrinks to 2600 |
| **F02**     | `switchToNextBatch` leaves `currentBatchOffset` unchanged                                 | Offset stays 0 after switch                               |
| **F03**     | `prepareImageList` wipes tracker when one page is exhausted                               | 10 shown entries → 0; page reused                         |
| **F04/F18** | `addImageToShown` + timer before `readFile`; failure still `DISPLAY_IMAGE` with `data:''` | Failed download still tracked                             |
| **F05**     | Error 120 → retry `limit=500`, caller still steps by 3000                                 | 6000 photos → 1000 reachable                              |
| **F06**     | `path = filename`; tracker discards ID from `ID\|path`                                    | 10 photos → 9 paths; photo 8 filtered by photo 3          |
| **F07**     | Auth/network/page errors resolve as `[]` / partial success                                | Login fail → `[]`; mid-page fail stops scan               |
| **F08**     | `IMAGE_UPDATED` before `onload` / DOM; no token; no FAILED                                | ACK payload `{url}` only                                  |
| **F09**     | `__dirname/../..` → MagicMirror root for tracker/cache/metadata                           | Bundle + path evidence                                    |
| **F10**     | No single-flight on `getNextImage`; flag only guards preload                              | Source inspection                                         |
| **F11**     | `writeFile` truncated debug log on every re-init (Gate 3: append-only + rotate)           | Fixed in Gate 3 Package D                                 |
| **F12**     | Full tracker re-read after every append                                                   | 20 appends → 20 `readFileSync`                            |
| **F13**     | Session leak, `_sid` in URLs, stale URL as image, GET+passwd                              | 6 logins / 6 sessions / 0 logouts                         |
| **F19**     | Offset paging over changing album                                                         | 5 inserts → 5 duplicates; 5 deletes → 5 skips             |
| **F20**     | `playVideo` shell-interpolates socket input                                               | `x; touch /tmp/pwned` in `exec` string                    |
| **F28**     | gitignore / cursorignore gaps                                                             | **Fixed in Gate 1 hygiene**                               |

## Prioritized root causes

1. **RC1 (P0)** – Batch oscillation (F02+F03): playback progress coupled to API offsets; stale offset + premature tracker reset. Evidence: offset 50 re-requested, tracker wiped, unique < total.
2. **RC2 (P0)** – Tracker resets without a completed cycle (F03, F07, F15).
3. **RC3 (P0)** – Incomplete catalog (F01, F05, F19).
4. **RC4 (P0)** – Filename identity (F06).
5. **RC5 (P1)** – Mark-shown without display ACK (F04, F08, F18).
6. **RC6 (P1)** – Concurrency / lifecycle (F10, F16, F17).
7. **RC7 (P1, Security)** – F20 RCE; session/token leaks (F13).

## Bugfix vs redesign

A minimal fix (update offset in `switchToNextBatch`, tighten reset condition) only patches RC1 partially. RC2–RC5 remain because batch ↔ playback coupling is the structural cause. **Decision:** targeted redesign of the data layer (catalog ⊥ playback ⊥ ACK) while keeping layout, cache keys, metadata format and build tooling.

## Alternatives ruled out (re-verified)

- Fisher-Yates shuffle is present (not the cause of repeats).
- Periodic catalog refresh timer is removed from `SlideshowController`.
- `BackgroundDownloader` is never instantiated.
- `MemoryMonitor` only triggers disk cache eviction.
