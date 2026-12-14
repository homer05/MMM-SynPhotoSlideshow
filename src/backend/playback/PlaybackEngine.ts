/**
 * PlaybackEngine – shuffle bag over the full unique catalog, independent of
 * API paging and of the image cache (IR05 / IR08).
 */

import {
  DEFAULT_HISTORY_LIMIT,
  DEFAULT_MAX_RETRIES,
  PLAYBACK_STATE_SCHEMA,
  type CatalogEntry,
  type CatalogSnapshot,
  type PlaybackCounters,
  type PlaybackState,
  type PhotoKey,
  type QuarantineEntry
} from './types';

export type Rng = () => number;

const defaultRng: Rng = () => Math.random();

/** Fisher–Yates with injectable RNG */
export const shuffleKeys = (
  keys: PhotoKey[],
  rng: Rng = defaultRng
): PhotoKey[] => {
  const out = [...keys];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

export const emptyState = (
  fingerprint: string,
  cycleId = 1
): PlaybackState => ({
  schemaVersion: PLAYBACK_STATE_SCHEMA,
  fingerprint,
  cycleId,
  pending: [],
  displayed: [],
  retries: {},
  quarantined: {},
  history: []
});

export const computeCounters = (
  state: PlaybackState,
  catalogTotal: number
): PlaybackCounters => {
  const removed = 0;
  const relevant = Math.max(0, catalogTotal - removed);
  const successfullyDisplayed = state.displayed.length;
  const quarantined = Object.keys(state.quarantined).length;
  const retryPending = Object.values(state.retries).filter((n) => n > 0).length;
  const inFlight = state.inFlight ? 1 : 0;
  return {
    catalogTotal,
    successfullyDisplayed,
    pending: state.pending.length,
    inFlight,
    retryPending,
    quarantined,
    removed,
    playbackCoverage: relevant === 0 ? 1 : successfullyDisplayed / relevant,
    processingProgress:
      relevant === 0 ? 1 : (successfullyDisplayed + quarantined) / relevant,
    unexpectedRepeats: state.unexpectedRepeats ?? 0,
    cycleId: state.cycleId
  };
};

/**
 * IR13 – Drop persisted inFlight; re-queue the key if it was not ACKed.
 * New displays always mint a fresh token after restore.
 */
export const recoverInFlight = (state: PlaybackState): PlaybackState => {
  const inflight = state.inFlight;
  if (!inflight) {
    return { ...state, inFlight: undefined };
  }
  const displayed = new Set(state.displayed);
  let pending = [...state.pending];
  if (!displayed.has(inflight.key) && !pending.includes(inflight.key)) {
    pending = [inflight.key, ...pending];
  }
  return {
    ...state,
    pending,
    inFlight: undefined
  };
};

export default class PlaybackEngine {
  private readonly rng: Rng;

  private readonly maxRetries: number;

  private readonly historyLimit: number;

  /** IR41 – when true, pending follows ascending synologyId (not shuffle) */
  private readonly deterministicOrder: boolean;

  private catalog = new Map<PhotoKey, CatalogEntry>();

  private state: PlaybackState = emptyState('');

  constructor(
    options: {
      rng?: Rng;
      maxRetries?: number;
      historyLimit?: number;
      deterministicOrder?: boolean;
    } = {}
  ) {
    this.rng = options.rng ?? defaultRng;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.historyLimit = options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
    this.deterministicOrder = options.deterministicOrder === true;
  }

  /** Order catalog keys for a new bag (IR26 / IR41). */
  private orderKeys(keys: PhotoKey[]): PhotoKey[] {
    if (!this.deterministicOrder) {
      return shuffleKeys(keys, this.rng);
    }
    return [...keys].sort((a, b) => {
      const ea = this.catalog.get(a);
      const eb = this.catalog.get(b);
      const ida = ea?.synologyId ?? 0;
      const idb = eb?.synologyId ?? 0;
      if (ida !== idb) return ida - idb;
      // Tie-breaker: space then key string
      const sa = ea?.spaceId ?? 0;
      const sb = eb?.spaceId ?? 0;
      if (sa !== sb) return sa - sb;
      return a.localeCompare(b);
    });
  }

  getState(): PlaybackState {
    return this.state;
  }

  setState(state: PlaybackState): void {
    this.state = state;
  }

  getCatalogEntry(key: PhotoKey): CatalogEntry | undefined {
    return this.catalog.get(key);
  }

  getCatalogSize(): number {
    return this.catalog.size;
  }

  counters(): PlaybackCounters {
    return computeCounters(this.state, this.catalog.size);
  }

  /**
   * Start a new cycle over the given catalog (IR06 default: ignore legacy displayed).
   */
  startNewCycle(snapshot: CatalogSnapshot): PlaybackState {
    this.catalog = new Map(snapshot.entries.map((e) => [e.key, e]));
    const pending = this.orderKeys(snapshot.entries.map((e) => e.key));
    this.state = {
      ...emptyState(snapshot.fingerprint, 1),
      pending
    };
    return this.state;
  }

  /** Restore after process restart (IR13: invalidate stale in-flight tokens) */
  restore(snapshot: CatalogSnapshot, state: PlaybackState): PlaybackState {
    this.catalog = new Map(snapshot.entries.map((e) => [e.key, e]));
    const recovered = recoverInFlight(state);
    this.state = this.reconcile(snapshot, recovered);
    // reconcile may keep inFlight if still in catalog – strip again
    this.state = recoverInFlight(this.state);
    return this.state;
  }

  /**
   * Reconcile playback with a new catalog (IR05).
   * - Same fingerprint: keep state.
   * - New keys: insert into pending at random positions (not before in-flight).
   * - Removed keys: drop from pending/retries; leave displayed history intact.
   */
  reconcile(snapshot: CatalogSnapshot, state?: PlaybackState): PlaybackState {
    const current = state ?? this.state;
    this.catalog = new Map(snapshot.entries.map((e) => [e.key, e]));
    const catalogKeys = new Set(snapshot.entries.map((e) => e.key));

    if (
      current.fingerprint === snapshot.fingerprint &&
      current.pending.length + current.displayed.length > 0
    ) {
      this.state = current;
      return this.state;
    }

    const displayed = current.displayed.filter((k) => catalogKeys.has(k));
    const displayedSet = new Set(displayed);
    const quarantined: Record<PhotoKey, QuarantineEntry> = {};
    for (const [key, value] of Object.entries(current.quarantined)) {
      if (catalogKeys.has(key)) quarantined[key] = value;
    }
    const retries: Record<PhotoKey, number> = {};
    for (const [key, value] of Object.entries(current.retries)) {
      if (catalogKeys.has(key) && !displayedSet.has(key)) retries[key] = value;
    }

    let pending = current.pending.filter(
      (k) => catalogKeys.has(k) && !displayedSet.has(k) && !quarantined[k]
    );
    const pendingSet = new Set(pending);
    const newcomers = snapshot.entries
      .map((e) => e.key)
      .filter(
        (k) => !displayedSet.has(k) && !pendingSet.has(k) && !quarantined[k]
      );

    if (this.deterministicOrder) {
      // IR41 – append newcomers in stable synologyId order at end of pending
      pending = [...pending, ...this.orderKeys(newcomers)];
    } else {
      for (const key of newcomers) {
        const insertAt =
          this.state.inFlight && pending.length > 0
            ? 1 + Math.floor(this.rng() * pending.length)
            : Math.floor(this.rng() * (pending.length + 1));
        pending = [
          ...pending.slice(0, insertAt),
          key,
          ...pending.slice(insertAt)
        ];
      }
    }

    // Brand-new fingerprint with empty prior → full reorder
    if (
      current.fingerprint !== snapshot.fingerprint &&
      displayed.length === 0 &&
      Object.keys(quarantined).length === 0
    ) {
      pending = this.orderKeys([...catalogKeys]);
    }

    // IR36 – preserve source/journal/diagnostics; only catalog-derived fields change
    this.state = {
      schemaVersion: PLAYBACK_STATE_SCHEMA,
      fingerprint: snapshot.fingerprint,
      sourceFingerprint: current.sourceFingerprint,
      cycleId: current.cycleId || 1,
      journalWatermark: current.journalWatermark,
      pending,
      displayed,
      retries,
      quarantined,
      lastDisplayed: current.lastDisplayed,
      history: current.history.filter((k) => catalogKeys.has(k)),
      inFlight:
        current.inFlight && catalogKeys.has(current.inFlight.key)
          ? current.inFlight
          : undefined,
      unexpectedRepeats: current.unexpectedRepeats,
      manualReshows: current.manualReshows,
      failedDisplays: current.failedDisplays,
      completedCycles: current.completedCycles
    };
    return this.state;
  }

  /** Peek next pending key without consuming */
  peekNext(): PhotoKey | null {
    return this.state.pending[0] ?? null;
  }

  beginDisplay(token: string): PhotoKey | null {
    if (this.state.inFlight) return this.state.inFlight.key;
    const [key] = this.state.pending;
    if (!key) return null;
    this.state = {
      ...this.state,
      inFlight: { key, token, startedAt: Date.now() }
    };
    return key;
  }

  /**
   * Successful ACK for the current in-flight token.
   * Returns null if token is stale/duplicate.
   */
  acknowledge(token: string): PlaybackState | null {
    const inflight = this.state.inFlight;
    if (!inflight || inflight.token !== token) return null;
    const { key } = inflight;
    const pending = this.state.pending.filter((k) => k !== key);
    const alreadyDisplayed = this.state.displayed.includes(key);
    const displayed = alreadyDisplayed
      ? this.state.displayed
      : [...this.state.displayed, key];
    // IR18: measure unexpected auto-repeats within the same cycle
    const unexpectedRepeats =
      (this.state.unexpectedRepeats ?? 0) + (alreadyDisplayed ? 1 : 0);
    const history = [...this.state.history, key].slice(-this.historyLimit);
    const retries = { ...this.state.retries };
    delete retries[key];
    this.state = {
      ...this.state,
      pending,
      displayed,
      retries,
      lastDisplayed: key,
      history,
      inFlight: undefined,
      unexpectedRepeats
    };
    return this.state;
  }

  /**
   * Failed display: retry or quarantine. Never counts as displayed (IR05).
   */
  fail(token: string, reason: string): PlaybackState | null {
    const inflight = this.state.inFlight;
    if (!inflight || inflight.token !== token) return null;
    const { key } = inflight;
    const attempts = (this.state.retries[key] ?? 0) + 1;
    const pending = this.state.pending.filter((k) => k !== key);
    if (attempts >= this.maxRetries) {
      this.state = {
        ...this.state,
        pending,
        retries: { ...this.state.retries },
        quarantined: {
          ...this.state.quarantined,
          [key]: { reason, since: Date.now(), attempts }
        },
        inFlight: undefined,
        failedDisplays: (this.state.failedDisplays ?? 0) + 1
      };
      delete this.state.retries[key];
    } else {
      // Fair retry: push to end of pending
      this.state = {
        ...this.state,
        pending: [...pending, key],
        retries: { ...this.state.retries, [key]: attempts },
        inFlight: undefined,
        failedDisplays: (this.state.failedDisplays ?? 0) + 1
      };
    }
    return this.state;
  }

  /**
   * Cycle is complete when pending empty, nothing in flight, and every catalog
   * key is displayed or quarantined.
   */
  isCycleComplete(): boolean {
    if (this.state.pending.length > 0 || this.state.inFlight) return false;
    for (const key of this.catalog.keys()) {
      if (!this.state.displayed.includes(key) && !this.state.quarantined[key]) {
        return false;
      }
    }
    return this.catalog.size > 0;
  }

  /**
   * Start next cycle: re-shuffle all catalog keys, clear displayed, give
   * quarantined another chance.
   */
  startNextCycle(): PlaybackState {
    const previousLast =
      this.state.history[this.state.history.length - 1] ??
      this.state.lastDisplayed;
    const pending = this.orderKeys([...this.catalog.keys()]);
    // IR27 – avoid last-of-cycle === first-of-next when ≥2 photos (shuffle only)
    if (
      !this.deterministicOrder &&
      previousLast &&
      pending.length >= 2 &&
      pending[0] === previousLast
    ) {
      const swapWith = 1 + Math.floor(this.rng() * (pending.length - 1));
      [pending[0], pending[swapWith]] = [pending[swapWith], pending[0]];
    }
    this.state = {
      schemaVersion: PLAYBACK_STATE_SCHEMA,
      fingerprint: this.state.fingerprint,
      sourceFingerprint: this.state.sourceFingerprint,
      cycleId: this.state.cycleId + 1,
      journalWatermark: this.state.journalWatermark,
      pending,
      displayed: [],
      retries: {},
      quarantined: {},
      history: [],
      lastDisplayed: undefined,
      inFlight: undefined,
      unexpectedRepeats: 0,
      manualReshows: 0,
      failedDisplays: 0,
      completedCycles: (this.state.completedCycles ?? 0) + 1
    };
    return this.state;
  }

  /** PREVIOUS: re-show last history entry without affecting the automatic bag */
  previousKey(): PhotoKey | null {
    if (this.state.history.length < 2) {
      return this.state.history[0] ?? this.state.lastDisplayed ?? null;
    }
    // history[-1] is current; previous is history[-2]
    return this.state.history[this.state.history.length - 2] ?? null;
  }

  /** IR18: record a manual re-show (PREVIOUS) separately from unexpected repeats */
  recordManualReshow(): void {
    this.state = {
      ...this.state,
      manualReshows: (this.state.manualReshows ?? 0) + 1
    };
  }

  recordFailedDisplay(): void {
    this.state = {
      ...this.state,
      failedDisplays: (this.state.failedDisplays ?? 0) + 1
    };
  }
}
