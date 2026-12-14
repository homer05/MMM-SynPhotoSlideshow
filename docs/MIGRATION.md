# Migration (Gate 3 → production)

## What is preserved

| Asset              | Path (typical)                                                               | Gate 3 behaviour                                           |
| ------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Image cache        | `img_cache/`                                                                 | Keys unchanged; reuse existing 22 GB                       |
| Photo metadata     | `photo_metadata.json`                                                        | Outside cache; not deleted by eviction                     |
| Env                | `.env`                                                                       | Operator-owned; never in git                               |
| Legacy trackers    | `filesShownTracker.txt` (MM root and/or module)                              | Not auto-imported (`PLAYBACK_IMPORT_LEGACY_TRACKER=false`) |
| New playback state | `data/playback-state.json`, `data/playback-journal.log`, `data/catalog.json` | Created on first reliable-playback run                     |

## Source / instance isolation (IR35)

- Fingerprint includes hashed account + share token identity + module identifier.
- If legacy flat `data/catalog.json` / `playback-state.json` already exist, that flat layout is kept (single-NAS compat).
- New installs without flat data use `data/instances/<identifier>_<fp8>/`.

## First boot expectations

- Offline: restore catalog only if `sourceFingerprint` matches.
- Empty catalog: recovery refresh retries (IR38); no manual restart required when NAS returns.
- Global NAS failure budget: recovery health-checks with backoff (IR37).

## IR11 (open)

Map the productive binary/tree on `mm2` to the exact development baseline before trusting migration notes for that host.
