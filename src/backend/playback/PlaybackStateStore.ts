/**
 * Persistent playback state + append-only ACK journal (IR07 / IR12 / IR19).
 *
 * Guarantees (IR45 – at-least-once, not exactly-once):
 * - Journal appends are fsynced before an ACK/FAIL is considered durable.
 * - Full state snapshots are periodic (and on cycle / compact), not every ACK.
 * - Replay applies only journal entries for the snapshot's cycleId AND matching
 *   sourceFingerprint with seq > journalWatermark (IR12 / IR32).
 * - Fail entries restore retries / quarantine / failedDisplays (IR34).
 * - Ambiguous legacy journal lines without a matching sourceFingerprint are
 *   skipped (watermark advanced only) when the snapshot has a sourceFingerprint.
 * - On crash between display and journal fsync the photo may show again once
 *   (prefer repeat over silent loss). Directory fsync is best-effort on Linux;
 *   Windows durability ordering is not claimed.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import Log from '../Logger';
import {
  ensureDataDir,
  readJsonFile,
  resolveDataPaths,
  writeJsonAtomic,
  type DataPaths
} from './DataDirectory';
import {
  DEFAULT_HISTORY_LIMIT,
  PLAYBACK_STATE_SCHEMA,
  type PlaybackState,
  type PhotoKey
} from './types';

export type JournalKind = 'ack' | 'fail' | 'cycle' | 'compact';

export interface JournalEntry {
  seq: number;
  at: number;
  kind: JournalKind;
  token?: string;
  key?: PhotoKey;
  cycleId?: number;
  /** Generation / source fingerprint binding (optional) */
  sourceFingerprint?: string;
  /** Fail-event payload (IR34) */
  attempts?: number;
  reason?: string;
  quarantined?: boolean;
}

export interface PlaybackStateStoreOptions {
  /** Write a full atomic snapshot every N ACKs (default 25). 1 = every ACK. */
  snapshotEveryAcks?: number;
  /** Soft journal size before compaction (bytes) */
  maxJournalBytes?: number;
  /** When false, skip `.bak` copies on periodic snapshots (IR19) */
  keepStateBackup?: boolean;
  /** IR35 – isolate state/journal under data/instances/<key>/ when no legacy flat data */
  instanceKey?: string;
}

export interface CommitFailMeta {
  attempts: number;
  reason?: string;
  quarantined?: boolean;
}

const DEFAULT_SNAPSHOT_EVERY = 25;
const DEFAULT_MAX_JOURNAL_BYTES = 2 * 1024 * 1024;
const MIGRATION_MARKER = 'legacy-tracker-migration.done';

const isValidJournalEntry = (value: unknown): value is JournalEntry => {
  if (!value || typeof value !== 'object') return false;
  const entry = value as JournalEntry;
  if (typeof entry.seq !== 'number' || !Number.isFinite(entry.seq))
    return false;
  if (typeof entry.at !== 'number') return false;
  if (
    entry.kind !== 'ack' &&
    entry.kind !== 'fail' &&
    entry.kind !== 'cycle' &&
    entry.kind !== 'compact'
  ) {
    return false;
  }
  return true;
};

export default class PlaybackStateStore {
  private readonly paths: DataPaths;

  private writeChain: Promise<void> = Promise.resolve();

  private seq = 0;

  private acksSinceSnapshot = 0;

  private readonly snapshotEveryAcks: number;

  private readonly maxJournalBytes: number;

  private readonly keepStateBackup: boolean;

  constructor(
    moduleRoot?: string,
    dataDirOverride?: string,
    options: PlaybackStateStoreOptions = {}
  ) {
    this.paths = resolveDataPaths(moduleRoot, dataDirOverride, {
      instanceKey: options.instanceKey
    });
    this.snapshotEveryAcks = Math.max(
      1,
      options.snapshotEveryAcks ?? DEFAULT_SNAPSHOT_EVERY
    );
    this.maxJournalBytes = options.maxJournalBytes ?? DEFAULT_MAX_JOURNAL_BYTES;
    this.keepStateBackup = options.keepStateBackup !== false;
  }

  get statePath(): string {
    return this.paths.playbackStateFile;
  }

  get journalPath(): string {
    return this.paths.playbackJournalFile;
  }

  get dataPaths(): DataPaths {
    return this.paths;
  }

  get migrationMarkerPath(): string {
    return path.join(this.paths.dataDir, MIGRATION_MARKER);
  }

  /** Serialize all mutations so journal and snapshot never interleave */
  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(op, op);
    this.writeChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async load(): Promise<PlaybackState | null> {
    ensureDataDir(this.paths);
    const state = await readJsonFile<PlaybackState>(
      this.paths.playbackStateFile
    );
    if (!state) return null;
    if (state.schemaVersion !== PLAYBACK_STATE_SCHEMA) {
      Log.warn(`Playback state schema mismatch; starting fresh`);
      return null;
    }
    const journal = await this.readJournal();
    if (journal.length > 0) {
      this.seq = Math.max(
        this.seq,
        journal[journal.length - 1].seq,
        state.journalWatermark ?? 0
      );
      return this.replayJournal(state, journal);
    }
    this.seq = Math.max(this.seq, state.journalWatermark ?? 0);
    return state;
  }

  async save(state: PlaybackState): Promise<void> {
    return this.enqueue(async () => {
      ensureDataDir(this.paths);
      await writeJsonAtomic(this.paths.playbackStateFile, state, {
        keepBackup: this.keepStateBackup
      });
      this.acksSinceSnapshot = 0;
    });
  }

  async appendJournal(
    entry: Omit<JournalEntry, 'seq' | 'at'>
  ): Promise<JournalEntry> {
    return this.enqueue(async () => this.appendJournalUnlocked(entry));
  }

  private async appendJournalUnlocked(
    entry: Omit<JournalEntry, 'seq' | 'at'>
  ): Promise<JournalEntry> {
    ensureDataDir(this.paths);
    this.seq += 1;
    const full: JournalEntry = { ...entry, seq: this.seq, at: Date.now() };
    const line = `${JSON.stringify(full)}\n`;
    const handle = await fs.promises.open(this.paths.playbackJournalFile, 'a');
    try {
      await handle.writeFile(line, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    return full;
  }

  /**
   * Persist ACK: journal fsync first; full snapshot only periodically (IR19).
   * State.journalWatermark is advanced only when a snapshot is written.
   */
  async commitAck(
    state: PlaybackState,
    token: string,
    key: PhotoKey
  ): Promise<PlaybackState> {
    return this.enqueue(async () => {
      const journalEntry = await this.appendJournalUnlocked({
        kind: 'ack',
        token,
        key,
        cycleId: state.cycleId,
        sourceFingerprint: state.sourceFingerprint
      });

      this.acksSinceSnapshot += 1;
      const stateMissing = !fs.existsSync(this.paths.playbackStateFile);
      const shouldSnapshot =
        stateMissing ||
        this.acksSinceSnapshot >= this.snapshotEveryAcks ||
        state.pending.length === 0;

      if (!shouldSnapshot) {
        return state;
      }

      const snapshotted: PlaybackState = {
        ...state,
        journalWatermark: journalEntry.seq,
        inFlight: undefined
      };
      await writeJsonAtomic(this.paths.playbackStateFile, snapshotted, {
        keepBackup: this.keepStateBackup
      });
      this.acksSinceSnapshot = 0;
      await this.maybeCompact(snapshotted);
      return snapshotted;
    });
  }

  /**
   * Crash-safe cycle transition: journal `cycle` marker → atomic snapshot with
   * watermark advanced so prior-cycle ACKs are never replayed (IR12).
   */
  async commitCycleTransition(state: PlaybackState): Promise<PlaybackState> {
    return this.enqueue(async () => {
      const journalEntry = await this.appendJournalUnlocked({
        kind: 'cycle',
        cycleId: state.cycleId,
        sourceFingerprint: state.sourceFingerprint
      });
      const snapshotted: PlaybackState = {
        ...state,
        journalWatermark: journalEntry.seq,
        inFlight: undefined,
        displayed: [...state.displayed],
        pending: [...state.pending]
      };
      // Keep a backup on cycle boundaries (rare, high value)
      await writeJsonAtomic(this.paths.playbackStateFile, snapshotted, {
        keepBackup: true
      });
      this.acksSinceSnapshot = 0;
      await this.maybeCompact(snapshotted, true);
      return snapshotted;
    });
  }

  async commitFail(
    state: PlaybackState,
    token: string,
    key: PhotoKey,
    meta?: CommitFailMeta
  ): Promise<PlaybackState> {
    return this.enqueue(async () => {
      const attempts = meta?.attempts ?? state.retries[key] ?? 0;
      const quarantined = meta?.quarantined ?? Boolean(state.quarantined[key]);
      await this.appendJournalUnlocked({
        kind: 'fail',
        token,
        key,
        cycleId: state.cycleId,
        sourceFingerprint: state.sourceFingerprint,
        attempts,
        reason: meta?.reason,
        quarantined
      });
      return state;
    });
  }

  async readJournal(): Promise<JournalEntry[]> {
    try {
      const raw = await fs.promises.readFile(
        this.paths.playbackJournalFile,
        'utf8'
      );
      const entries: JournalEntry[] = [];
      for (const line of raw.split(/\r?\n/u)) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isValidJournalEntry(parsed)) {
            entries.push(parsed);
          } else {
            Log.warn(`Skipping invalid journal line`);
          }
        } catch {
          Log.warn(`Skipping corrupt journal line`);
        }
      }
      return entries;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /**
   * Apply ack/fail entries for this cycle + source with seq > watermark
   * (IR12 / IR32 / IR34).
   */
  private replayJournal(
    state: PlaybackState,
    journal: JournalEntry[]
  ): PlaybackState {
    const watermark = state.journalWatermark ?? 0;
    const next: PlaybackState = {
      ...state,
      pending: [...state.pending],
      displayed: [...state.displayed],
      retries: { ...state.retries },
      quarantined: { ...state.quarantined },
      history: [...state.history]
    };
    const displayed = new Set(next.displayed);
    let maxApplied = watermark;

    for (const entry of journal) {
      if (entry.seq <= watermark) continue;

      if (entry.kind === 'cycle' || entry.kind === 'compact') {
        maxApplied = Math.max(maxApplied, entry.seq);
        continue;
      }

      // IR32 – never apply entries from another source / generation
      if (!this.journalEntryMatchesSource(state, entry)) {
        maxApplied = Math.max(maxApplied, entry.seq);
        continue;
      }

      if (entry.cycleId !== undefined && entry.cycleId !== state.cycleId) {
        maxApplied = Math.max(maxApplied, entry.seq);
        continue;
      }

      if (entry.kind === 'fail' && entry.key) {
        this.applyFailEntry(next, entry);
        maxApplied = Math.max(maxApplied, entry.seq);
        continue;
      }

      if (entry.kind !== 'ack' || !entry.key) {
        maxApplied = Math.max(maxApplied, entry.seq);
        continue;
      }

      if (displayed.has(entry.key)) {
        maxApplied = Math.max(maxApplied, entry.seq);
        continue;
      }

      // IR46 – mirror PlaybackEngine.beginDisplay + acknowledge for fields the
      // periodic snapshot may not have captured yet. Idempotent: a key already
      // in `displayed` is skipped above, so counters move once per key.
      const newcomers = next.newcomerKeys ?? [];
      const wasNewcomer = newcomers.includes(entry.key);
      displayed.add(entry.key);
      next.displayed.push(entry.key);
      next.pending = next.pending.filter((k) => k !== entry.key);
      next.lastDisplayed = entry.key;
      next.history = [...next.history, entry.key].slice(-DEFAULT_HISTORY_LIMIT);
      next.newcomerKeys = newcomers.filter((k) => k !== entry.key);
      next.autoDisplayCount = (next.autoDisplayCount ?? 0) + 1;
      next.consecutiveNewcomerDisplays = wasNewcomer
        ? (next.consecutiveNewcomerDisplays ?? 0) + 1
        : 0;
      delete next.retries[entry.key];
      maxApplied = Math.max(maxApplied, entry.seq);
    }

    next.journalWatermark = maxApplied;
    return next;
  }

  /**
   * When the snapshot carries a sourceFingerprint, journal entries must match
   * it. Entries missing a fingerprint are treated as ambiguous legacy and
   * skipped (IR32).
   */
  private journalEntryMatchesSource(
    state: PlaybackState,
    entry: JournalEntry
  ): boolean {
    if (!state.sourceFingerprint) return true;
    if (!entry.sourceFingerprint) return false;
    return entry.sourceFingerprint === state.sourceFingerprint;
  }

  private applyFailEntry(next: PlaybackState, entry: JournalEntry): void {
    const key = entry.key!;
    if (next.displayed.includes(key)) return;
    const attempts = entry.attempts ?? next.retries[key] ?? 1;
    if (entry.quarantined) {
      next.quarantined[key] = {
        reason: entry.reason || 'display-failed',
        since: entry.at,
        attempts
      };
      delete next.retries[key];
      next.pending = next.pending.filter((k) => k !== key);
    } else {
      next.retries[key] = Math.max(next.retries[key] ?? 0, attempts);
      if (!next.pending.includes(key)) {
        next.pending = [...next.pending, key];
      }
    }
    next.failedDisplays = Math.max(next.failedDisplays ?? 0, attempts);
  }

  private async maybeCompact(
    state: PlaybackState,
    force = false
  ): Promise<void> {
    try {
      const stat = await fs.promises.stat(this.paths.playbackJournalFile);
      if (!force && stat.size < this.maxJournalBytes) return;
    } catch {
      if (!force) return;
    }
    this.seq += 1;
    const marker: JournalEntry = {
      seq: this.seq,
      at: Date.now(),
      kind: 'compact',
      cycleId: state.cycleId,
      sourceFingerprint: state.sourceFingerprint
    };
    const tmp = `${this.paths.playbackJournalFile}.tmp`;
    await fs.promises.writeFile(tmp, `${JSON.stringify(marker)}\n`, 'utf8');
    const handle = await fs.promises.open(tmp, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(tmp, this.paths.playbackJournalFile);
    const compacted: PlaybackState = {
      ...state,
      journalWatermark: marker.seq
    };
    await writeJsonAtomic(this.paths.playbackStateFile, compacted, {
      keepBackup: this.keepStateBackup
    });
    Log.info('Playback journal compacted');
  }

  hasMigrationMarker(): boolean {
    return fs.existsSync(this.migrationMarkerPath);
  }

  writeMigrationMarker(): void {
    ensureDataDir(this.paths);
    fs.writeFileSync(
      this.migrationMarkerPath,
      `${JSON.stringify({ at: Date.now(), version: 1 })}\n`,
      'utf8'
    );
  }

  /**
   * Backup legacy trackers once (IR25). Idempotent via migration marker.
   * Never deletes originals.
   */
  backupLegacyTrackers(): string[] {
    if (this.hasMigrationMarker()) {
      return [];
    }
    const backed: string[] = [];
    for (const tracker of this.paths.legacyTrackers) {
      if (!fs.existsSync(tracker)) continue;
      const dest = `${tracker}.bak-gate2`;
      if (fs.existsSync(dest)) {
        continue;
      }
      try {
        fs.copyFileSync(tracker, dest);
        backed.push(dest);
        Log.info(`Legacy tracker backed up: ${tracker} -> ${dest}`);
      } catch (error) {
        Log.warn(
          `Could not back up legacy tracker ${tracker}: ${(error as Error).message}`
        );
      }
    }
    this.writeMigrationMarker();
    return backed;
  }

  resolveModuleRelative(...parts: string[]): string {
    return path.join(this.paths.moduleRoot, ...parts);
  }
}
