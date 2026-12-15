/**
 * Shared playback / catalog types for the reliable-playback redesign.
 * Lead-owned: Agents A–C must not change these without Lead coordination.
 */

/** Stable photo identity: namespace hash of NAS host + space + Synology unit id */
export type PhotoKey = string;

export type AlbumSourceKind =
  | 'person'
  | 'concept'
  | 'geocoding'
  | 'tag'
  | 'album'
  | 'shared'
  | 'all';

export interface CatalogEntry {
  key: PhotoKey;
  synologyId: number;
  spaceId: number;
  filename: string;
  takenAt?: number;
  indexedAt?: number;
  thumbCacheKey?: string;
  /** Source album descriptors that contributed this photo (for diagnostics) */
  sources: string[];
}

export type ErrorReason =
  | 'auth'
  | 'session'
  | 'param'
  | 'transient'
  | 'inconsistent';

export type PageOutcome =
  | {
      kind: 'page';
      rawCount: number;
      items: CatalogEntry[];
      skipped: number;
      requestedLimit: number;
      effectiveLimit: number;
      /**
       * Unfiltered record ids from the API page (photos + videos).
       * Used for repeated-page detection (IR16) – never derive from filtered items alone.
       */
      rawRecordIds: number[];
      /** Optional API-reported total for the list (when Synology provides it) */
      reportedTotal?: number;
    }
  | { kind: 'end'; rawCount: 0 }
  | { kind: 'error'; reason: ErrorReason; code?: number; message?: string };

export interface SourceStats {
  source: string;
  kind: AlbumSourceKind;
  sourceId: number;
  pages: number;
  rawRecords: number;
  filteredRecords: number;
  duplicateRecords: number;
}

export type ScanStatus = 'complete' | 'partial' | 'failed' | 'inconsistent';

export interface ScanResult {
  status: ScanStatus;
  entries: CatalogEntry[];
  stats: SourceStats[];
  fingerprint: string;
  scannedAt: number;
  /** Why the scan is not complete (for partial/failed/inconsistent) */
  reason?: string;
}

export interface CatalogSnapshot {
  schemaVersion: 1;
  fingerprint: string;
  scannedAt: number;
  sourceNs: string;
  entries: CatalogEntry[];
  stats: SourceStats[];
  /**
   * Source/config fingerprint at scan time (IR35).
   * Offline restore must refuse a catalog whose source does not match.
   */
  sourceFingerprint?: string;
}

export interface QuarantineEntry {
  reason: string;
  since: number;
  attempts: number;
}

export interface PlaybackState {
  schemaVersion: 1;
  /** Catalog content fingerprint (photo set) */
  fingerprint: string;
  /**
   * Source/config fingerprint (NAS + filters + module instance).
   * Distinct from catalog content fingerprint (IR15 / IR31).
   */
  sourceFingerprint?: string;
  cycleId: number;
  /**
   * Highest journal seq already folded into this snapshot (IR12 / IR19).
   * Replay applies only entries with seq > journalWatermark for this cycleId.
   */
  journalWatermark?: number;
  pending: PhotoKey[];
  displayed: PhotoKey[];
  retries: Record<PhotoKey, number>;
  quarantined: Record<PhotoKey, QuarantineEntry>;
  lastDisplayed?: PhotoKey;
  /** Bounded history for PREVIOUS (most-recent last) */
  history: PhotoKey[];
  inFlight?: {
    key: PhotoKey;
    token: string;
    startedAt: number;
  };
  /** Measured unexpected auto-display repeats in the current cycle (IR18) */
  unexpectedRepeats?: number;
  /** Manual PREVIOUS / re-show count (IR18) – not unexpected */
  manualReshows?: number;
  /** Failed display attempts in current cycle (IR18) */
  failedDisplays?: number;
  /** Completed full cycles since install (IR18) */
  completedCycles?: number;
  /**
   * PhotoKeys discovered by a successful catalog refresh that still await
   * display in the current cycle (new-photo priority). Not set on initial
   * catalog build.
   */
  newcomerKeys?: PhotoKey[];
  /** Auto-displays in cycle (for interleave every Nth) */
  autoDisplayCount?: number;
  /** Consecutive newcomer auto-displays (priority fairness) */
  consecutiveNewcomerDisplays?: number;
}

export type NewPhotoPlaybackMode = 'random' | 'priority' | 'interleave';

export const DEFAULT_CATALOG_REFRESH_INTERVAL_MS = 3_600_000;
export const DEFAULT_NEW_PHOTO_PLAYBACK_MODE: NewPhotoPlaybackMode =
  'interleave';
export const DEFAULT_NEW_PHOTO_INTERLEAVE_INTERVAL = 5;

export interface PlaybackCounters {
  catalogTotal: number;
  successfullyDisplayed: number;
  pending: number;
  inFlight: number;
  retryPending: number;
  quarantined: number;
  removed: number;
  /** successfullyDisplayed / (catalogTotal - removed) */
  playbackCoverage: number;
  /** (successfullyDisplayed + quarantined) / (catalogTotal - removed) */
  processingProgress: number;
  unexpectedRepeats: number;
  cycleId: number;
}

export interface DisplayAck {
  token: string;
  key?: PhotoKey;
  path?: string;
}

export interface DisplayFailed {
  token: string;
  key?: PhotoKey;
  path?: string;
  reason?: string;
}

export const PLAYBACK_STATE_SCHEMA = 1 as const;
export const CATALOG_SCHEMA = 1 as const;

/** Default max retries before quarantine within a cycle */
export const DEFAULT_MAX_RETRIES = 3;

/** Bound PREVIOUS history length */
export const DEFAULT_HISTORY_LIMIT = 50;
