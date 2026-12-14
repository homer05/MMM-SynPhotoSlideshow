# Crash recovery guarantees (IR45)

## Claims

Playback persistence provides **at-least-once** durability after a successful
journal append + `fsync`, or after an atomic state snapshot (tmp write →
`fsync` → rename). It does **not** claim exactly-once delivery of displays or
journal application across all failure modes.

| Operation          | Durability                                          | Notes                                                        |
| ------------------ | --------------------------------------------------- | ------------------------------------------------------------ |
| Journal append     | Line written + file `fsync` before ACK/FAIL returns | Crash before fsync → photo may show again                    |
| State snapshot     | Atomic rename after tmp `fsync`                     | Periodic (default every 25 ACKs) and on cycle/compact        |
| Journal compaction | Rewrite journal to compact marker + snapshot        | Force-compact on cycle transition                            |
| Cycle transition   | `cycle` journal marker then snapshot with watermark | Prior-cycle ACKs never resurrect displayed                   |
| Backup recovery    | Optional `.bak` copy before overwrite               | Disabled for frequent snapshots when `keepStateBackup=false` |
| Directory fsync    | Best-effort after rename on non-Windows             | Skipped on Windows; some filesystems ignore it               |

## Replay rules

1. Apply only entries with `seq > journalWatermark`.
2. Require matching `cycleId` for ACK/FAIL application.
3. Require matching `sourceFingerprint` when the snapshot has one (IR32).
4. Ambiguous legacy lines without `sourceFingerprint` are skipped when the
   snapshot is source-bound.
5. FAIL entries restore retries / quarantine / failedDisplays (IR34).

## Platform notes

- **Linux (mm2 / aarch64):** file + best-effort directory fsync after rename.
  Power loss still depends on the SD card / filesystem (`ext4` + barriers).
- **Windows (dev):** directory fsync is skipped; NTFS rename durability is not
  asserted beyond Node’s `rename` semantics. Use Linux for production claims.

## Non-claims

- No exactly-once ACK semantics.
- No guarantee that an in-flight display without a journalled ACK is forgotten
  (recoverInFlight clears the token; the photo returns to pending).
- Image cache files are not journalled; cache-first offline display is best-effort
  against the existing on-disk cache keys.
