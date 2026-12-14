# Performance Report (Gate 3)

## Important

All numbers below are from a **Windows development PC** unless marked otherwise.  
They are **not** Raspberry Pi (`mm2` / aarch64 / SD card) measurements.

## IR42 – write amplification (productive defaults)

Harness: `src/regression/playback/IR42-write-amplification-measure.regression.test.ts`

Defaults under test: `snapshotEveryAcks=25`, `keepStateBackup=true`.

Example run (100 photos, one cycle):

| Metric                     | Example value |
| -------------------------- | ------------- |
| Journal bytes (final)      | ~8.7 KB       |
| Full state snapshot writes | 4             |
| Backup file size observed  | ~2.8 KB       |
| Elapsed                    | ~169 ms       |
| Heap delta                 | ~4 MB         |

Compared to ACK-every-snapshot, periodic snapshots cut full JSON rewrites by roughly an order of magnitude for this N.

## Prior Gate 2.1 note

Earlier Gate 2.1 amplification tests used `snapshotEveryAcks=250` and `keepStateBackup=false`, which understated backup cost relative to production defaults. IR42 uses productive defaults first.

## Cache size (F24)

`ImageCache.getCurrentCacheSize()` recalculates the directory walk only when dirty (init / eviction / clear), not on every call.

## Open Pi work (Gate 4)

- Journal + snapshot + backup bytes and fsync counts on `mm2`
- Max RSS / heap under 10k–100k catalogs
- SD wear estimate over multi-day run
- Compare snapshot intervals (10 / 25 / 50 / 100) on device
