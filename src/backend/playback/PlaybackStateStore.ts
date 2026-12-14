/**
 * Persistent playback state + append-only ACK journal (IR07).
 *
 * Guarantees (documented / tested):
 * - Snapshots are written atomically (tmp + fsync + rename).
 * - Journal appends are fsynced before the next image is treated as displayed.
 * - Double / late ACKs are ignored by token.
 * - On crash between display and journal fsync the photo may be shown again
 *   once after recovery (at-least-once, prefer repeat over silent loss).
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
}

const MAX_JOURNAL_BYTES = 2 * 1024 * 1024; // 2 MiB soft limit before compaction

export default class PlaybackStateStore {
  private readonly paths: DataPaths;

  private writeChain: Promise<void> = Promise.resolve();

  private seq = 0;

  constructor(moduleRoot?: string, dataDirOverride?: string) {
    this.paths = resolveDataPaths(moduleRoot, dataDirOverride);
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
      this.seq = journal[journal.length - 1].seq;
      return this.replayJournal(state, journal);
    }
    return state;
  }

  async save(state: PlaybackState): Promise<void> {
    return this.enqueue(async () => {
      ensureDataDir(this.paths);
      await writeJsonAtomic(this.paths.playbackStateFile, state);
    });
  }

  async appendJournal(
    entry: Omit<JournalEntry, 'seq' | 'at'>
  ): Promise<JournalEntry> {
    return this.enqueue(async () => {
      ensureDataDir(this.paths);
      this.seq += 1;
      const full: JournalEntry = { ...entry, seq: this.seq, at: Date.now() };
      const line = `${JSON.stringify(full)}\n`;
      const handle = await fs.promises.open(
        this.paths.playbackJournalFile,
        'a'
      );
      try {
        await handle.writeFile(line, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      return full;
    });
  }

  /**
   * Persist ACK then update snapshot. Order: journal fsync → state snapshot.
   * The next display must await this promise (IR07).
   */
  async commitAck(
    state: PlaybackState,
    token: string,
    key: PhotoKey
  ): Promise<PlaybackState> {
    return this.enqueue(async () => {
      // Inline journal write (already on the write chain)
      this.seq += 1;
      const full: JournalEntry = {
        seq: this.seq,
        at: Date.now(),
        kind: 'ack',
        token,
        key,
        cycleId: state.cycleId
      };
      ensureDataDir(this.paths);
      const handle = await fs.promises.open(
        this.paths.playbackJournalFile,
        'a'
      );
      try {
        await handle.writeFile(`${JSON.stringify(full)}\n`, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await writeJsonAtomic(this.paths.playbackStateFile, state);
      await this.maybeCompact(state);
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
          entries.push(JSON.parse(line) as JournalEntry);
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

  private replayJournal(
    state: PlaybackState,
    journal: JournalEntry[]
  ): PlaybackState {
    const next: PlaybackState = {
      ...state,
      pending: [...state.pending],
      displayed: [...state.displayed],
      retries: { ...state.retries },
      quarantined: { ...state.quarantined },
      history: [...state.history]
    };
    const displayed = new Set(next.displayed);
    for (const entry of journal) {
      if (entry.kind !== 'ack' || !entry.key) continue;
      if (displayed.has(entry.key)) continue;
      displayed.add(entry.key);
      next.displayed.push(entry.key);
      next.pending = next.pending.filter((k) => k !== entry.key);
      next.lastDisplayed = entry.key;
    }
    return next;
  }

  private async maybeCompact(state: PlaybackState): Promise<void> {
    try {
      const stat = await fs.promises.stat(this.paths.playbackJournalFile);
      if (stat.size < MAX_JOURNAL_BYTES) return;
    } catch {
      return;
    }
    // Compact: snapshot already has full state; truncate journal with a marker
    this.seq += 1;
    const marker: JournalEntry = {
      seq: this.seq,
      at: Date.now(),
      kind: 'compact',
      cycleId: state.cycleId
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
    Log.info('Playback journal compacted');
  }

  /** Backup legacy tracker files in place (never delete) */
  backupLegacyTrackers(): string[] {
    const backed: string[] = [];
    for (const tracker of this.paths.legacyTrackers) {
      if (!fs.existsSync(tracker)) continue;
      const dest = `${tracker}.bak-gate2-${Date.now()}`;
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
    return backed;
  }

  resolveModuleRelative(...parts: string[]): string {
    return path.join(this.paths.moduleRoot, ...parts);
  }
}
