# Target Architecture (Gate 2 implemented)

Authoritative design for Gate 2+. Implementation status: [GATE2_REVIEW.md](GATE2_REVIEW.md).  
See also `.cursor/rules/reliable-playback-architecture.mdc`.

## Component diagram

```mermaid
flowchart LR
  Synology["Synology API"] --> Client["SynologyPhotosClient"]
  Client --> Catalog["PhotoCatalogService"]
  Catalog --> CatalogFile["catalog.json"]
  Catalog --> Engine["PlaybackEngine"]
  Engine --> Store["PlaybackStateStore"]
  Controller["SlideshowController"] --> Engine
  Controller --> Processor["ImageProcessor + ImageCache"]
  Controller --> Helper["node_helper"]
  Helper --> Frontend["ModuleController"]
  Frontend --> Helper
```

## Shared interfaces (Lead-owned, `src/backend/playback/types.ts` in Gate 2)

```ts
type PhotoKey = string; // `${sourceNs}:${spaceId}:${synologyId}`

interface CatalogEntry {
  key: PhotoKey;
  synologyId: number;
  spaceId: number;
  filename: string;
  takenAt?: number;
  thumbCacheKey?: string;
  sources: string[];
}

type PageOutcome =
  | { kind: 'page'; rawCount: number; items: CatalogEntry[]; skipped: number }
  | { kind: 'end' }
  | {
      kind: 'error';
      reason: 'auth' | 'session' | 'param' | 'transient';
      code?: number;
    };

interface PlaybackState {
  schemaVersion: 1;
  fingerprint: string;
  cycleId: number;
  pending: PhotoKey[];
  displayed: PhotoKey[];
  retries: Record<PhotoKey, number>;
  quarantined: Record<PhotoKey, { reason: string; since: number }>;
  lastDisplayed?: PhotoKey;
  history: PhotoKey[]; // bounded, for PREVIOUS
}
```

## Invariants

1. **Paging per source.** Offset += raw record count (videos included). Error 120 halves page size at the same offset (min 50). End = empty page. Repeated-page detection uses **raw** record ids (IR16), not filtered photo ids. Overlap / total-drift → `inconsistent` (IR17); only `complete` replaces the active catalog. Synology does not offer a consistent snapshot cursor for personal albums — empty page alone does **not** prove completeness.
2. **Journal.** ACK lines are cycle-bound; replay uses `journalWatermark` + matching `cycleId` (IR12). Snapshots are periodic (IR19).
3. **Source vs content fingerprint.** `sourceFingerprint` binds NAS/filters/instance (no secrets); content fingerprint is the photo set (IR15/IR31).
4. **Typed errors.** Never collapse failures to `[]`. Partial/failed scans keep the last valid catalog and the playback state.
5. **PhotoKey identity.** Never use filename as identity.
6. **Display ACK.** `DISPLAY_IMAGE` carries `{token, key}`. Only `IMAGE_UPDATED` after `onload` + DOM insertion marks displayed. `IMAGE_FAILED` / timeout → retry → quarantine (after 3).
7. **Cycle reset** only when every catalog key is displayed or quarantined.
8. **Persistence.** Atomic snapshot (`tmp` + fsync + rename) + append-only ACK journal. No per-image full-file rewrite.
9. **URLs.** Built at download time from current session. Never persisted, logged, or sent to the frontend. `FILELIST` = counters only.
10. **Cache keys unchanged:** `thumbnail_<id>_<space>`, `original_<id>_<space>`.
11. **Data directory.** Default `<module>/data` via a single resolver; migrate legacy tracker from module root **and** MagicMirror root.
12. **Exactly-once bound.** Abrupt power loss between display and journal fsync → at-most-one repeat after restart.

## Config migration (backward compatible)

| New                            | Default         | Notes                                                                           |
| ------------------------------ | --------------- | ------------------------------------------------------------------------------- |
| `SYNOLOGY_PAGE_SIZE`           | 500             | Used when set; else fall back to `SYNOLOGY_MAX_PHOTOS` with deprecation warning |
| `SYNOLOGY_CATALOG_LIMIT`       | 0               | 0 = unlimited (explicit)                                                        |
| `CATALOG_REFRESH_INTERVAL`     | 21600000        | Independent of playback                                                         |
| `PLAYBACK_STATE_ENABLED`       | true            |                                                                                 |
| `PLAYBACK_DIAGNOSTICS_ENABLED` | false           |                                                                                 |
| `PLAYBACK_ACK_TIMEOUT`         | 30000           |                                                                                 |
| `DATA_DIR`                     | `<module>/data` |                                                                                 |

`SYNOLOGY_MAX_PHOTOS` keeps its current fork meaning (API request size), never becomes a catalog hard cap silently.

`SHOW_ALL_IMAGES_BEFORE_RESTART=false` (legacy ImageListManager path) means there is **no** guarantee that every photo is shown before the list restarts; the module may reshuffle or reload without completing a full pass. On the reliable-playback path, cycle completion is enforced by the PlaybackEngine instead; this flag does not disable that cycle bag.

`RANDOMIZE_IMAGE_ORDER=false` (IR41) keeps ascending `synologyId` order across start, restore, catalog refresh/reconcile, and cycle transitions (not only first initialization).

`CATALOG_REFRESH_INTERVAL` defaults to `3600000` (1h); `0` disables. Deferred refresh retries after ACK/FAILED when a tick hits `displayInFlight`.

`NEW_PHOTO_PLAYBACK_MODE` (`random` | `priority` | `interleave`) and `NEW_PHOTO_INTERLEAVE_INTERVAL` control how PhotoKeys first seen on a **successful** catalog refresh enter the current cycle. Initial catalog build does not mark the full set as newcomers; `newcomerKeys` are persisted in `PlaybackState`.

## Ownership

See `.cursor/rules/agent-file-ownership.mdc` and `.cursor/agents/*.md`.
