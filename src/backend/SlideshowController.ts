/**
 * SlideshowController.ts
 *
 * Main controller for slideshow logic
 * Orchestrates all backend components
 */

import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import Log from './Logger';
import ImageListManager from './ImageListManager';
import TimerManager from './TimerManager';
import ConfigLoader from './ConfigLoader';
import SynologyManager from './SynologyManager';
import ImageProcessor from './ImageProcessor';
import ImageCache from './ImageCache';
import MemoryMonitor from './MemoryMonitor';
import BackgroundDownloader from './BackgroundDownloader';
import ImageDisplayLogger from './ImageDisplayLogger';
import PhotoCatalogService, {
  type CatalogSource
} from './catalog/PhotoCatalogService';
import CatalogStore from './catalog/CatalogStore';
import PlaybackEngine from './playback/PlaybackEngine';
import PlaybackStateStore from './playback/PlaybackStateStore';
import { migrateLegacyFlatDataOnce } from './playback/DataDirectory';
import { migrateLegacyTrackers } from './playback/LegacyTrackerMigration';
import {
  computeSourceFingerprint,
  instanceDataKey
} from './playback/sourceFingerprint';
import type { DisplayAck, DisplayFailed, PhotoKey } from './playback/types';
import {
  computeBackoffMs,
  DEFAULT_EMPTY_CATALOG_RETRY_MS,
  DEFAULT_GLOBAL_FAILURE_BUDGET,
  DEFAULT_NAS_RECOVERY_BASE_MS,
  DEFAULT_NAS_RECOVERY_MAX_MS
} from './playback/RetryPolicy';
import type { ImageInfo, ModuleConfig } from '../types';

export type NotificationCallback = (
  notification: string,
  payload?: unknown
) => void;
/**
 * Main slideshow controller
 * Handles all business logic for the slideshow module
 */
export default class SlideshowController {
  private readonly imageListManager: ImageListManager;

  private readonly timerManager: TimerManager;

  private readonly synologyManager: SynologyManager;

  private imageCache: ImageCache | null = null;

  private imageProcessor: ImageProcessor | null = null;

  private memoryMonitor: MemoryMonitor | null = null;

  private backgroundDownloader: BackgroundDownloader | null = null;

  private imageDisplayLogger: ImageDisplayLogger | null = null;

  private config: ModuleConfig | null = null;

  private isRetryingImageLoad = false;

  private isLoadingNextBatch = false; // Flag to prevent multiple simultaneous batch loads

  private readonly notificationCallback: NotificationCallback;

  private catalogService: PhotoCatalogService | null = null;

  private playbackEngine: PlaybackEngine | null = null;

  private playbackStore: PlaybackStateStore | null = null;

  private reliablePlayback = true;

  private displayInFlight = false;

  /** Token currently awaiting ACK (IR14) */
  private activeDisplayToken: string | null = null;

  /** Authoritative key for activeDisplayToken (IR24) */
  private activeDisplayKey: PhotoKey | null = null;

  private ackTimer: NodeJS.Timeout | null = null;

  /** Token the ackTimer belongs to – ignore timeouts for superseded displays */
  private ackTimerToken: string | null = null;

  /** Display generation; stale download callbacks must not notify (IR14) */
  private displayGeneration = 0;

  private paused = false;

  private globalFailureStreak = 0;

  private initialized = false;

  /** IR44 – single-flight initialization */
  private initPromise: Promise<void> | null = null;

  private memoryMonitorStarted = false;

  private catalogRefreshTimer: NodeJS.Timeout | null = null;

  private catalogScanInFlight = false;

  private sourceFingerprint = '';

  /** IR40 – serialize ACK / FAILED / cycle / refresh transitions */
  private transitionChain: Promise<void> = Promise.resolve();

  /** IR49 – >0 while a transition is executing; nested ops run inline (no deadlock) */
  private transitionDepth = 0;

  /** After persistence failure, block further successful advances (IR40) */
  private persistenceBlocked = false;

  /** IR37 – NAS recovery health-check timer */
  private nasRecoveryTimer: NodeJS.Timeout | null = null;

  private nasRecoveryAttempt = 0;

  /** True once a catalog-backed cycle has started playback */
  private playbackStarted = false;

  /** Catalog refresh requested while displayInFlight – retry after ACK/FAILED */
  private catalogRefreshDeferred = false;

  constructor(notificationCallback: NotificationCallback) {
    this.notificationCallback = notificationCallback;
    this.imageListManager = new ImageListManager();
    this.timerManager = new TimerManager();
    this.synologyManager = new SynologyManager();
    Log.info('SlideshowController initialized');
  }

  private enqueueTransition<T>(op: () => Promise<T>): Promise<T> {
    const run = this.transitionChain.then(
      async () => {
        this.transitionDepth += 1;
        try {
          return await op();
        } finally {
          this.transitionDepth -= 1;
        }
      },
      async () => {
        this.transitionDepth += 1;
        try {
          return await op();
        } finally {
          this.transitionDepth -= 1;
        }
      }
    );
    this.transitionChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /**
   * IR49 – callers already inside the transition chain must not enqueue again
   * (that waits for the active operation and deadlocks). External callers queue.
   */
  private requestNextImage(): void {
    if (this.transitionDepth > 0) {
      void this.getNextImageReliable();
      return;
    }
    void this.getNextImage();
  }

  /**
   * Initialize the controller with configuration (IR44 single-flight).
   */
  async initialize(payload: Partial<ModuleConfig>): Promise<void> {
    if (this.initialized && this.config) {
      Log.info('initialize() ignored – already running (F16)');
      return undefined;
    }
    if (this.initPromise) {
      Log.info('initialize() joining in-flight initialization (IR44)');
      await this.initPromise;
      return undefined;
    }

    this.initPromise = this.initializeOnce(payload);
    try {
      await this.initPromise;
    } finally {
      // Keep initPromise set so late callers still join / no-op after success
      if (!this.initialized) {
        this.initPromise = null;
      }
    }
    return undefined;
  }

  private async initializeOnce(payload: Partial<ModuleConfig>): Promise<void> {
    const config = ConfigLoader.initialize(payload);
    this.config = config;
    this.reliablePlayback = config.playbackStateEnabled !== false;

    if (config.enableImageCache) {
      this.imageCache = new ImageCache(config);
      await this.imageCache.initialize();
    }

    if (config.logLevel === 'debug') {
      const cacheDir =
        config.imageCachePath || path.join(__dirname, '.image-cache');
      this.imageDisplayLogger = new ImageDisplayLogger(cacheDir);
      this.imageDisplayLogger.setEnabled(true);
      Log.debug('Image display debug logging enabled');
    }

    if (config.enableMemoryMonitor !== false && !this.memoryMonitorStarted) {
      this.memoryMonitor = new MemoryMonitor(config);
      this.memoryMonitor.onCleanupNeeded(() => {
        Log.info('Running memory cleanup');
        if (this.imageCache) {
          void this.imageCache.evictOldFiles();
        }
      });
      this.memoryMonitor.start();
      this.memoryMonitorStarted = true;
    }

    this.imageProcessor = new ImageProcessor(config, this.imageCache);
    this.initialized = true;

    setTimeout(() => {
      if (this.reliablePlayback) {
        void this.startReliablePlayback(config);
      } else {
        void this.gatherImageList(config, true, 0, true).then(() => {
          this.requestNextImage();
        });
      }
    }, 200);
  }

  /**
   * Gate 2/3 reliable path sources. Prefer client.resolveCatalogSources (IR22)
   * so album/tag/share/all participate with legacy filter priority.
   */
  private buildCatalogSources(config: ModuleConfig): CatalogSource[] {
    return [
      ...(config.synologyPersonIds || []).map(
        (id): CatalogSource => ({
          kind: 'person',
          id,
          paramName: 'person_id'
        })
      ),
      ...(config.synologyConceptIds || []).map(
        (id): CatalogSource => ({
          kind: 'concept',
          id,
          paramName: 'concept_id'
        })
      ),
      ...(config.synologyGeocodingIds || []).map(
        (id): CatalogSource => ({
          kind: 'geocoding',
          id,
          paramName: 'geocoding_id'
        })
      )
    ];
  }

  private async resolveCatalogSources(
    config: ModuleConfig
  ): Promise<CatalogSource[]> {
    const client = this.synologyManager.getClient();
    if (client && typeof client.resolveCatalogSources === 'function') {
      return client.resolveCatalogSources();
    }
    return this.buildCatalogSources(config);
  }

  private async startReliablePlayback(config: ModuleConfig): Promise<void> {
    this.sourceFingerprint = computeSourceFingerprint(config);
    const instanceKey = instanceDataKey(
      config.identifier,
      this.sourceFingerprint
    );
    if (config.playbackMigrateLegacyData) {
      migrateLegacyFlatDataOnce(config.dataDir, instanceKey);
    }
    this.playbackStore = new PlaybackStateStore(undefined, config.dataDir, {
      instanceKey
    });
    this.catalogService = new PhotoCatalogService(
      new CatalogStore(undefined, config.dataDir, { instanceKey })
    );
    this.catalogService.setSourceFingerprint(this.sourceFingerprint);
    this.playbackEngine = new PlaybackEngine({
      // IR26/IR41: deterministic synologyId order when randomize is false
      deterministicOrder: config.randomizeImageOrder === false,
      newPhotoMode: config.newPhotoPlaybackMode,
      interleaveInterval: config.newPhotoInterleaveInterval
    });

    migrateLegacyTrackers(
      this.playbackStore,
      {
        schemaVersion: 1,
        fingerprint: '',
        scannedAt: 0,
        sourceNs: '',
        entries: [],
        stats: []
      },
      { importLegacy: false }
    );

    const client = await this.synologyManager.ensureClient(config);
    const pageSize = config.synologyPageSize || config.synologyMaxPhotos || 500;
    const catalogLimit = config.synologyCatalogLimit ?? 0;

    // IR35 – offline catalog only when source identity matches
    let snapshot = await this.catalogService.loadActive(this.sourceFingerprint);

    if (client) {
      const sources = await this.resolveCatalogSources(config);
      if (sources.length > 0) {
        const scan = await this.catalogService.scanWithClient(
          config.synologyUrl,
          sources,
          client,
          { pageSize, catalogLimit }
        );
        snapshot = this.catalogService.getActive() ?? snapshot;
        if (scan.status !== 'complete') {
          Log.warn(
            `Catalog scan ${scan.status}; using last valid catalog if any`
          );
        }
      } else {
        Log.warn('IR22: no resolvable catalog sources for current config');
      }
    } else {
      // IR20: offline startup – keep persisted catalog + playback state
      Log.warn(
        'Synology unavailable at start – attempting offline catalog restore'
      );
    }

    if (!snapshot || snapshot.entries.length === 0) {
      Log.warn('No usable catalog (online or offline)');
      this.notificationCallback('BACKGROUNDSLIDESHOW_READY', {
        identifier: config.identifier
      });
      // IR38 – keep retrying until a catalog appears; do not require operator restart
      this.scheduleCatalogRefresh(config, true);
      return;
    }

    this.notificationCallback('BACKGROUNDSLIDESHOW_FILELIST', {
      imageList: [],
      catalogSize: snapshot.entries.length,
      fingerprint: snapshot.fingerprint
    });

    const prior = await this.playbackStore.load();
    const sourceOk =
      !prior?.sourceFingerprint ||
      prior.sourceFingerprint === this.sourceFingerprint;

    if (prior && sourceOk) {
      // IR15: content fingerprint may change; reconcile keeps cycle + displayed
      this.playbackEngine.restore(snapshot, {
        ...prior,
        sourceFingerprint: this.sourceFingerprint
      });
      Log.info(
        `[PLAYBACK] Restored cycle ${prior.cycleId}: displayed=${this.playbackEngine.getState().displayed.length} pending=${this.playbackEngine.getState().pending.length}`
      );
    } else {
      if (prior && !sourceOk) {
        Log.warn(
          'Source fingerprint changed – starting a fresh playback cycle (IR31)'
        );
      }
      const migration = migrateLegacyTrackers(this.playbackStore, snapshot, {
        importLegacy: config.playbackImportLegacyTracker === true
      });
      this.playbackEngine.startNewCycle(snapshot);
      const state = this.playbackEngine.getState();
      state.sourceFingerprint = this.sourceFingerprint;
      if (config.randomizeImageOrder === false) {
        // IR26: deterministic catalog order (synologyId asc), not a fixed RNG shuffle
        state.pending = [...snapshot.entries]
          .sort((a, b) => a.synologyId - b.synologyId)
          .map((e) => e.key);
        this.playbackEngine.setState(state);
      }
      if (migration.mode === 'imported' && migration.importedKeys.length > 0) {
        const imported = new Set(migration.importedKeys);
        state.displayed = migration.importedKeys;
        state.pending = state.pending.filter((k) => !imported.has(k));
        this.playbackEngine.setState(state);
      }
      await this.playbackStore.save(this.playbackEngine.getState());
    }

    this.logPlaybackDiagnostics();
    this.notificationCallback('BACKGROUNDSLIDESHOW_READY', {
      identifier: config.identifier
    });
    this.playbackStarted = true;
    this.scheduleCatalogRefresh(config);
    this.requestNextImage();
  }

  /**
   * IR15 – independent catalog refresh. 0 disables. No parallel scans.
   * Content fingerprint changes reconcile into the current cycle; they do not
   * force a new cycleId by themselves.
   *
   * @param forceRecovery – IR38: use a default retry interval when config interval is 0
   */
  private scheduleCatalogRefresh(
    config: ModuleConfig,
    forceRecovery = false
  ): void {
    if (this.catalogRefreshTimer) {
      clearInterval(this.catalogRefreshTimer);
      this.catalogRefreshTimer = null;
    }
    // Explicit 0 disables; undefined should already be defaulted to 1h in ConfigLoader
    let interval = config.catalogRefreshInterval ?? 0;
    if ((!interval || interval <= 0) && forceRecovery) {
      interval = DEFAULT_EMPTY_CATALOG_RETRY_MS;
    }
    if (!interval || interval <= 0) {
      Log.info('Catalog refresh disabled (CATALOG_REFRESH_INTERVAL=0)');
      return;
    }
    Log.info(`Catalog refresh scheduled every ${interval}ms`);
    this.catalogRefreshTimer = setInterval(() => {
      void this.refreshCatalog(config);
    }, interval);
  }

  private flushDeferredCatalogRefresh(): void {
    if (!this.catalogRefreshDeferred || !this.config) return;
    this.catalogRefreshDeferred = false;
    Log.info('Running deferred catalog refresh');
    void this.refreshCatalog(this.config);
  }

  private async refreshCatalog(config: ModuleConfig): Promise<void> {
    return this.enqueueTransition(async () => {
      if (this.catalogScanInFlight || !this.catalogService) {
        return;
      }
      if (!this.playbackEngine) {
        return;
      }
      if (this.displayInFlight) {
        this.catalogRefreshDeferred = true;
        Log.debug('Catalog refresh deferred – display in flight (will retry)');
        return;
      }
      this.catalogScanInFlight = true;
      try {
        const client = await this.synologyManager.ensureClient(config);
        if (!client) {
          Log.warn('Catalog refresh skipped – Synology unavailable');
          return;
        }
        const sources = await this.resolveCatalogSources(config);
        if (sources.length === 0) return;
        const pageSize =
          config.synologyPageSize || config.synologyMaxPhotos || 500;
        const before = this.catalogService.getActive()?.fingerprint;
        const hadNoCatalog = !before || before.length === 0;
        const scan = await this.catalogService.scanWithClient(
          config.synologyUrl,
          sources,
          client,
          { pageSize, catalogLimit: config.synologyCatalogLimit ?? 0 }
        );
        if (scan.status !== 'complete') {
          Log.warn(`Catalog refresh not applied (${scan.status})`);
          return;
        }
        const snapshot = this.catalogService.getActive();
        if (!snapshot) return;

        if (snapshot.fingerprint === before && this.playbackStarted) {
          Log.debug('Catalog refresh: content unchanged');
          return;
        }

        // IR48 – a completed scan with zero photos is a real catalog, not a failure.
        // Failed / partial scans returned above and left the previous cycle intact.
        if (snapshot.entries.length === 0) {
          if (!this.playbackStarted) {
            Log.info('[CATALOG] Successful empty catalog; playback stays idle');
            return;
          }
          const prior = this.playbackEngine.getState();
          this.playbackEngine.reconcile(snapshot, {
            ...prior,
            sourceFingerprint: this.sourceFingerprint
          });
          await this.playbackStore?.save(this.playbackEngine.getState());
          Log.info(
            '[CATALOG] Successful empty catalog applied; pending cleared'
          );
          return;
        }

        if (!this.playbackStarted || hadNoCatalog) {
          // IR38 – first usable catalog after empty start
          this.playbackEngine.startNewCycle(snapshot);
          const state = this.playbackEngine.getState();
          state.sourceFingerprint = this.sourceFingerprint;
          if (config.randomizeImageOrder === false) {
            state.pending = [...snapshot.entries]
              .sort((a, b) => a.synologyId - b.synologyId)
              .map((e) => e.key);
            this.playbackEngine.setState(state);
          }
          await this.playbackStore?.save(this.playbackEngine.getState());
          this.playbackStarted = true;
          this.globalFailureStreak = 0;
          this.clearNasRecoveryTimer();
          Log.info(
            `[CATALOG] Bootstrap after empty start: ${snapshot.entries.length} photos`
          );
          if (!this.paused) {
            this.requestNextImage();
          }
          return;
        }

        const priorPending = this.playbackEngine.getState().pending.length;
        const priorInFlight = Boolean(this.playbackEngine.getState().inFlight);
        const state = this.playbackEngine.getState();
        this.playbackEngine.reconcile(snapshot, {
          ...state,
          sourceFingerprint: this.sourceFingerprint
        });
        await this.playbackStore?.save(this.playbackEngine.getState());
        Log.info(
          `[CATALOG] Refresh applied; pending=${this.playbackEngine.getState().pending.length}`
        );
        // IR48 – resume only after an empty bag (not on every content tweak)
        if (
          priorPending === 0 &&
          !priorInFlight &&
          !this.paused &&
          !this.displayInFlight &&
          this.playbackEngine.getState().pending.length > 0
        ) {
          this.requestNextImage();
        }
      } catch (error) {
        Log.error(`Catalog refresh failed: ${(error as Error).message}`);
      } finally {
        this.catalogScanInFlight = false;
      }
    });
  }

  /**
   * Optional diagnostics snapshot (off unless playbackDiagnosticsEnabled).
   * Aggregates only – no filenames, credentials, or tokens.
   */
  getDiagnosticsSnapshot(): Record<string, string | number> | null {
    if (!this.playbackEngine) return null;
    const c = this.playbackEngine.counters();
    const state = this.playbackEngine.getState();
    return {
      catalogPhotos: c.catalogTotal,
      cycle: c.cycleId,
      displayed: c.successfullyDisplayed,
      pending: c.pending,
      quarantined: c.quarantined,
      unexpectedRepeats: c.unexpectedRepeats,
      coveragePercent: Number((c.playbackCoverage * 100).toFixed(2)),
      completedCycles: state.completedCycles ?? 0,
      nasStatus: this.globalFailureStreak > 0 ? 'degraded' : 'online',
      playbackStarted: this.playbackStarted ? 1 : 0
    };
  }

  private logPlaybackDiagnostics(): void {
    if (!this.playbackEngine || !this.config?.playbackDiagnosticsEnabled) {
      const c = this.playbackEngine?.counters();
      if (c) {
        Log.info(
          `[PLAYBACK] Cycle: ${c.cycleId} Displayed: ${c.successfullyDisplayed} Pending: ${c.pending} Coverage: ${(c.playbackCoverage * 100).toFixed(2)}%`
        );
      }
      return;
    }
    const c = this.playbackEngine.counters();
    Log.info(`[PLAYBACK] Cycle: ${c.cycleId}`);
    Log.info(`[PLAYBACK] Displayed: ${c.successfullyDisplayed}`);
    Log.info(`[PLAYBACK] Pending: ${c.pending}`);
    Log.info(`[PLAYBACK] Quarantined: ${c.quarantined}`);
    Log.info(`[PLAYBACK] Unexpected repeats: ${c.unexpectedRepeats}`);
    Log.info(`[PLAYBACK] Coverage: ${(c.playbackCoverage * 100).toFixed(2)}%`);
  }

  async handleDisplayAck(ack: DisplayAck): Promise<void> {
    return this.enqueueTransition(() => this.handleDisplayAckUnlocked(ack));
  }

  private async handleDisplayAckUnlocked(ack: DisplayAck): Promise<void> {
    if (!this.reliablePlayback || !this.playbackEngine || !this.playbackStore) {
      return;
    }
    // IR14: validate token before any side effects (timer / inFlight)
    if (this.activeDisplayToken && ack.token !== this.activeDisplayToken) {
      Log.debug(`Ignoring stale ACK token=${ack.token}`);
      return;
    }
    // IR39: mismatched key → full reject, zero side effects
    if (ack.key && this.activeDisplayKey && ack.key !== this.activeDisplayKey) {
      Log.warn(`Rejecting ACK with key mismatch for token=${ack.token} (IR39)`);
      return;
    }

    if (this.persistenceBlocked) {
      Log.warn('Ignoring ACK – persistence blocked after prior failure (IR40)');
      return;
    }

    const state = this.playbackEngine.acknowledge(ack.token);
    if (!state) {
      Log.debug(`Ignoring duplicate/unknown ACK token=${ack.token}`);
      return;
    }

    this.clearAckTimerIfToken(ack.token);

    const key = state.lastDisplayed;
    try {
      if (key) {
        await this.playbackStore.commitAck(state, ack.token, key);
      } else {
        await this.playbackStore.save(state);
      }
    } catch (error) {
      Log.error(`Persistence failed after ACK: ${(error as Error).message}`);
      this.persistenceBlocked = true;
      // Keep displayInFlight until operator/recovery clears the block
      return;
    }

    this.displayInFlight = false;
    this.activeDisplayToken = null;
    this.activeDisplayKey = null;
    this.globalFailureStreak = 0;
    this.clearNasRecoveryTimer();

    // IR43 – successful display only after validated ACK
    if (this.imageDisplayLogger && key) {
      const entry = this.playbackEngine.getCatalogEntry(key);
      void this.imageDisplayLogger.logEvent(
        'display-success',
        {
          identifier: this.config?.identifier || '',
          path: entry?.filename || key,
          metadata: undefined
        },
        entry?.synologyId
      );
    }

    this.logPlaybackDiagnostics();
    this.flushDeferredCatalogRefresh();

    if (this.playbackEngine.isCycleComplete()) {
      Log.info('Playback cycle complete – starting next cycle');
      this.playbackEngine.startNextCycle();
      try {
        await this.playbackStore.commitCycleTransition(
          this.playbackEngine.getState()
        );
      } catch (error) {
        Log.error(
          `Cycle transition persistence failed: ${(error as Error).message}`
        );
        this.persistenceBlocked = true;
        return;
      }
    }

    // IR29: ACK must not resume a paused slideshow
    if (this.paused) {
      return;
    }

    const speed = this.config?.slideshowSpeed || 10000;
    this.timerManager.startSlideshowTimer(() => {
      this.requestNextImage();
    }, speed);
  }

  async handleDisplayFailed(failure: DisplayFailed): Promise<void> {
    return this.enqueueTransition(() =>
      this.handleDisplayFailedUnlocked(failure)
    );
  }

  private async handleDisplayFailedUnlocked(
    failure: DisplayFailed
  ): Promise<void> {
    if (!this.reliablePlayback || !this.playbackEngine || !this.playbackStore) {
      return;
    }
    // IR14: stale / duplicate FAILED – no side effects
    if (this.activeDisplayToken && failure.token !== this.activeDisplayToken) {
      Log.debug(`Ignoring stale FAILED token=${failure.token}`);
      return;
    }
    // IR39: mismatched key → full reject
    if (
      failure.key &&
      this.activeDisplayKey &&
      failure.key !== this.activeDisplayKey
    ) {
      Log.warn(
        `Rejecting FAILED with key mismatch for token=${failure.token} (IR39)`
      );
      return;
    }

    const state = this.playbackEngine.fail(
      failure.token,
      failure.reason || 'display-failed'
    );
    if (!state) {
      Log.debug(`Ignoring unknown FAILED token=${failure.token}`);
      return;
    }

    const failedKey = this.activeDisplayKey;
    this.clearAckTimerIfToken(failure.token);
    this.displayInFlight = false;
    this.activeDisplayToken = null;
    this.activeDisplayKey = null;
    this.flushDeferredCatalogRefresh();

    const isGlobal =
      failure.reason === 'download-failed' ||
      failure.reason === 'ack-timeout' ||
      failure.reason === 'nas-unreachable';
    if (isGlobal) {
      this.globalFailureStreak += 1;
    }

    try {
      if (failedKey) {
        await this.playbackStore.commitFail(state, failure.token, failedKey, {
          attempts:
            state.retries[failedKey] ??
            state.quarantined[failedKey]?.attempts ??
            0,
          reason: failure.reason,
          quarantined: Boolean(state.quarantined[failedKey])
        });
      } else {
        await this.playbackStore.save(state);
      }
    } catch (error) {
      Log.error(`Persistence failed after FAILED: ${(error as Error).message}`);
      this.persistenceBlocked = true;
    }

    Log.warn(`Display failed token=${failure.token}: ${failure.reason ?? ''}`);

    if (this.paused) {
      return;
    }

    // IR21 + IR37: stop rapid cycling; schedule bounded NAS recovery
    if (
      this.playbackEngine.isCycleComplete() &&
      this.globalFailureStreak >= DEFAULT_GLOBAL_FAILURE_BUDGET
    ) {
      Log.warn(
        'Global failure budget exhausted – scheduling NAS recovery (IR37)'
      );
      this.scheduleNasRecovery();
      return;
    }

    if (this.persistenceBlocked) {
      return;
    }

    const delay = computeBackoffMs({
      attempt: this.globalFailureStreak,
      baseMs: 500,
      maxMs: 30_000
    });
    setTimeout(() => {
      this.requestNextImage();
    }, delay);
  }

  private clearNasRecoveryTimer(): void {
    if (this.nasRecoveryTimer) {
      clearTimeout(this.nasRecoveryTimer);
      this.nasRecoveryTimer = null;
    }
    this.nasRecoveryAttempt = 0;
  }

  /** IR37 – bounded health checks with backoff until NAS returns */
  private scheduleNasRecovery(): void {
    if (!this.config || this.paused) return;
    if (this.nasRecoveryTimer) return;

    const attempt = this.nasRecoveryAttempt;
    const delay = computeBackoffMs({
      attempt,
      baseMs: DEFAULT_NAS_RECOVERY_BASE_MS,
      maxMs: DEFAULT_NAS_RECOVERY_MAX_MS
    });
    Log.info(
      `NAS recovery health-check scheduled in ${delay}ms (attempt ${attempt})`
    );
    this.nasRecoveryTimer = setTimeout(() => {
      this.nasRecoveryTimer = null;
      void this.runNasRecoveryHealthCheck();
    }, delay);
  }

  private async runNasRecoveryHealthCheck(): Promise<void> {
    if (!this.config || this.paused) return;
    this.nasRecoveryAttempt += 1;
    try {
      const client = await this.synologyManager.ensureClient(this.config);
      if (!client) {
        Log.warn('NAS recovery: still unreachable');
        this.scheduleNasRecovery();
        return;
      }
      Log.info('NAS recovery: Synology reachable – resuming playback');
      this.globalFailureStreak = 0;
      this.clearNasRecoveryTimer();
      if (!this.playbackStarted && this.catalogService) {
        await this.refreshCatalog(this.config);
        return;
      }
      this.requestNextImage();
    } catch (error) {
      Log.warn(`NAS recovery health-check failed: ${(error as Error).message}`);
      this.scheduleNasRecovery();
    }
  }

  private clearAckTimerIfToken(token: string): void {
    if (this.ackTimer && this.ackTimerToken === token) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
      this.ackTimerToken = null;
    }
  }

  /**
   * Gather images from Synology and prepare the image list
   * @param config - Module configuration
   * @param sendNotification - Whether to send notification
   * @param offset - Offset for pagination (default: 0)
   * @param checkForNewFirst - If true, check for new photos first (default: false)
   */
  async gatherImageList(
    config: ModuleConfig,
    sendNotification = false,
    offset: number = 0,
    checkForNewFirst: boolean = false
  ): Promise<void> {
    if (!config?.synologyUrl) {
      this.notificationCallback('BACKGROUNDSLIDESHOW_REGISTER_CONFIG');
      return;
    }

    Log.info(
      `Gathering image list... (offset: ${offset}, checkForNewFirst: ${checkForNewFirst})`
    );

    // Check cache size and evict if needed
    if (this.imageCache && config.enableImageCache) {
      const currentSize = await this.imageCache.getCurrentCacheSize();
      const maxSize = config.imageCacheMaxSize || 50000; // Default 50GB in MB
      if (currentSize >= maxSize) {
        Log.info(
          `Cache size (${currentSize}MB) reached max (${maxSize}MB), evicting old files...`
        );
        await this.imageCache.evictOldFiles();
      }
    }

    const photos = await this.synologyManager.fetchPhotos(
      config,
      offset,
      checkForNewFirst
    );
    const finalImageList = this.imageListManager.prepareImageList(
      photos,
      config,
      false // Never preload in gatherImageList - preload is handled separately
    );

    // Update batch offset
    if (checkForNewFirst) {
      this.imageListManager.setCurrentBatchOffset(0);
    } else {
      this.imageListManager.setCurrentBatchOffset(offset);
    }

    if (this.imageCache && config.enableImageCache) {
      this.imageCache.preloadImages(finalImageList, (image, callback) => {
        this.imageProcessor?.readFile(
          image.path,
          callback,
          image.url,
          this.synologyManager.getClient(),
          image.synologyId,
          image.spaceId
        );
      });
    }

    this.notificationCallback('BACKGROUNDSLIDESHOW_FILELIST', {
      imageList: finalImageList
    });

    if (sendNotification) {
      this.notificationCallback('BACKGROUNDSLIDESHOW_READY', {
        identifier: config.identifier
      });
    }
  }

  /**
   * Get and display the next image in the slideshow
   */
  // Legacy batch path remains long; Gate 3 will delete it once reliable playback is default-only.
  // eslint-disable-next-line max-lines-per-function -- legacy fallback until Gate 3
  async getNextImage(): Promise<void> {
    Log.debug('Getting next image...');

    if (this.reliablePlayback && this.playbackEngine) {
      await this.enqueueTransition(() => this.getNextImageReliable());
      return;
    }

    if (!this.imageListManager || this.imageListManager.isEmpty()) {
      Log.debug('Image list empty, loading images...');
      if (this.config) {
        await this.gatherImageList(this.config, false, 0, true);
      }

      if (this.imageListManager.isEmpty()) {
        // Only schedule one retry attempt
        if (!this.isRetryingImageLoad) {
          Log.warn('No images available, retrying in 10 minutes');
          this.isRetryingImageLoad = true;
          setTimeout(() => {
            this.isRetryingImageLoad = false;
            this.getNextImage().catch((error) => {
              Log.error(
                `Error retrying image load: ${(error as Error).message}`
              );
            });
          }, 600000);
        }
        return;
      }
    }

    // Clear retry flag if we have images
    this.isRetryingImageLoad = false;

    // Check if we need to preload next batch (when only 2 images remain)
    const currentList = this.imageListManager.getList();
    const remainingImages = currentList.length - this.imageListManager.index;

    if (remainingImages <= 2 && !this.isLoadingNextBatch && this.config) {
      Log.info(
        `Only ${remainingImages} images remaining, preloading next batch in background...`
      );
      void this.preloadNextBatch(); // Load asynchronously without blocking
    }

    // Check if all images in current batch have been shown
    if (this.imageListManager.areAllImagesShown()) {
      Log.info(
        'All images in current batch have been shown, switching to next batch...'
      );

      if (!this.config) {
        return;
      }

      // If next batch was already preloaded, switch to it
      if (this.imageListManager.hasNextBatchPreloaded()) {
        Log.info('Switching to preloaded next batch');
        this.imageListManager.switchToNextBatch();
      } else {
        // Next batch not preloaded, load it now (fallback)
        Log.info('Next batch not yet preloaded, loading now...');

        // Check if all photos from Synology have been shown
        const allShownSet = this.imageListManager.readShownImagesTracker();
        const pageBatchSize = this.config.synologyMaxPhotos || 100;
        const currentOffset = this.imageListManager.getCurrentBatchOffset();

        // Try to load next batch
        // First, check for new photos (offset 0)
        const newPhotos = await this.synologyManager.fetchPhotos(
          this.config,
          0,
          true
        );

        if (newPhotos.length > 0) {
          // Filter out already shown photos
          const unseenNewPhotos = newPhotos.filter(
            (photo) => !allShownSet.has(photo.path)
          );

          if (unseenNewPhotos.length > 0) {
            Log.info(
              `Found ${unseenNewPhotos.length} new unseen photos, loading them first`
            );
            await this.gatherImageList(this.config, false, 0, true);
          } else {
            // No new unseen photos, load next batch
            const nextOffset = currentOffset + pageBatchSize;
            Log.info(`Loading next batch with offset ${nextOffset}`);
            await this.gatherImageList(this.config, false, nextOffset, false);
          }
        } else {
          // No new photos, try next batch
          const nextOffset = currentOffset + pageBatchSize;
          const nextBatchPhotos = await this.synologyManager.fetchPhotos(
            this.config,
            nextOffset,
            false
          );

          if (nextBatchPhotos.length > 0) {
            Log.info(`Loading next batch with offset ${nextOffset}`);
            await this.gatherImageList(this.config, false, nextOffset, false);
          } else {
            // No more photos available - all photos from Synology have been shown
            Log.info(
              'All photos from Synology have been shown, resetting tracker and starting from beginning'
            );
            this.imageListManager.resetShownImagesTracker();
            await this.gatherImageList(this.config, false, 0, true);
          }
        }

        // After loading new batch, get next image
        if (this.imageListManager.isEmpty()) {
          Log.warn('No images available after loading next batch');
          return;
        }
      }
    }

    const image = this.imageListManager.getNextImage();
    if (!image) {
      Log.error('Failed to get next image');
      return;
    }

    if (
      this.imageListManager.index === 0 &&
      this.config?.showAllImagesBeforeRestart
    ) {
      this.imageListManager.resetShownImagesTracker();
    }

    const imageUrl = image.url || null;
    const synologyClient = this.synologyManager.getClient();

    this.imageProcessor?.readFile(
      image.path,
      (data, metadata) => {
        const returnPayload: ImageInfo = {
          identifier: this.config?.identifier || '',
          path: image.path,
          data: data || '',
          index: this.imageListManager.index,
          total: this.imageListManager.getList().length,
          metadata
        };

        // Debug output for metadata
        if (metadata) {
          Log.debug(`Image metadata for "${image.path}":`);
          if (metadata.captureDate) {
            Log.debug(`  Capture Date: ${metadata.captureDate}`);
          }
          if (
            metadata.latitude !== undefined &&
            metadata.longitude !== undefined
          ) {
            Log.debug(
              `  Location: ${metadata.location} (${metadata.latitude}, ${metadata.longitude})`
            );
          }
          if (metadata.camera) {
            Log.debug(`  Camera: ${metadata.camera}`);
          }
        } else {
          Log.debug(`No metadata available for "${image.path}"`);
        }

        Log.debug(`Sending DISPLAY_IMAGE notification for "${image.path}"`);

        // Log image display to debug file if enabled
        if (this.imageDisplayLogger) {
          void this.imageDisplayLogger.logImageDisplay(
            returnPayload,
            image.synologyId
          );
        }

        this.notificationCallback(
          'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
          returnPayload
        );
      },
      imageUrl,
      synologyClient,
      image.synologyId,
      image.spaceId
    );

    const slideshowSpeed = this.config?.slideshowSpeed || 10000;
    Log.info(
      `Using slideshowSpeed: ${slideshowSpeed}ms (${slideshowSpeed / 1000}s)`
    );
    this.timerManager.startSlideshowTimer(() => {
      this.requestNextImage();
    }, slideshowSpeed);

    // Always track shown images in filesShownTracker.txt for debugging/auditing purposes
    // The filtering (excluding already shown images) only happens when showAllImagesBeforeRestart is true
    // Include synologyId for better tracking (format: ID|path)
    this.imageListManager.addImageToShown(image.path, image.synologyId);
  }

  /**
   * Reliable-playback next image: single-flight, tokenised DISPLAY_IMAGE,
   * timer starts only after ACK (F04/F08/F10/F18).
   */
  private async getNextImageReliable(): Promise<void> {
    if (!this.config || !this.playbackEngine || !this.playbackStore) return;
    if (this.paused) {
      Log.debug('getNextImageReliable skipped – paused');
      return;
    }
    if (this.displayInFlight) {
      Log.debug('getNextImageReliable skipped – display already in flight');
      return;
    }
    if (this.persistenceBlocked) {
      Log.warn('getNextImageReliable skipped – persistence blocked (IR40)');
      return;
    }

    // IR49 – reserve before any await so a concurrent NEXT cannot pass the check
    this.displayInFlight = true;

    // IR21: do not spin new cycles when the bag is only quarantined failures
    if (this.playbackEngine.isCycleComplete()) {
      if (this.globalFailureStreak >= DEFAULT_GLOBAL_FAILURE_BUDGET) {
        Log.warn('Holding playback – global failure budget exhausted');
        this.displayInFlight = false;
        this.scheduleNasRecovery();
        return;
      }
      this.playbackEngine.startNextCycle();
      try {
        await this.playbackStore.commitCycleTransition(
          this.playbackEngine.getState()
        );
      } catch (error) {
        Log.error(
          `Cycle transition persistence failed: ${(error as Error).message}`
        );
        this.displayInFlight = false;
        this.persistenceBlocked = true;
        return;
      }
    }

    const token = randomUUID();
    const key = this.playbackEngine.beginDisplay(token);
    if (!key) {
      Log.warn('No pending photos in playback engine');
      this.displayInFlight = false;
      return;
    }

    const entry = this.playbackEngine.getCatalogEntry(key);
    if (!entry) {
      this.playbackEngine.fail(token, 'missing-catalog-entry');
      try {
        await this.playbackStore.save(this.playbackEngine.getState());
      } catch (error) {
        Log.error(
          `Persistence failed after missing catalog entry: ${(error as Error).message}`
        );
        this.persistenceBlocked = true;
        this.displayInFlight = false;
        return;
      }
      this.displayInFlight = false;
      this.requestNextImage();
      return;
    }

    this.displayGeneration += 1;
    const generation = this.displayGeneration;
    this.activeDisplayToken = token;
    this.activeDisplayKey = key;

    const client = this.synologyManager.getClient();
    const url = this.buildThumbnailUrl(
      entry.synologyId,
      entry.thumbCacheKey,
      entry.spaceId
    );

    this.imageProcessor?.readFile(
      entry.filename,
      (data, metadata) => {
        // IR14: ignore late download callbacks after a newer display started
        if (
          generation !== this.displayGeneration ||
          this.activeDisplayToken !== token
        ) {
          Log.debug('Ignoring stale download callback');
          return;
        }
        if (!data) {
          void this.handleDisplayFailed({
            token,
            key,
            path: entry.filename,
            reason: 'download-failed'
          });
          return;
        }
        const counters = this.playbackEngine!.counters();
        const payload: ImageInfo = {
          identifier: this.config?.identifier || '',
          path: entry.filename,
          data,
          index: counters.successfullyDisplayed + 1,
          total: counters.catalogTotal,
          token,
          key,
          metadata
        };
        // IR43 – log request here; success only after validated ACK
        if (this.imageDisplayLogger) {
          void this.imageDisplayLogger.logEvent(
            'display-requested',
            payload,
            entry.synologyId
          );
        }
        this.notificationCallback('BACKGROUNDSLIDESHOW_DISPLAY_IMAGE', payload);

        const timeout = this.config?.playbackAckTimeout || 30000;
        if (this.ackTimer) {
          clearTimeout(this.ackTimer);
        }
        this.ackTimerToken = token;
        this.ackTimer = setTimeout(() => {
          if (this.ackTimerToken !== token) return;
          void this.handleDisplayFailed({
            token,
            key,
            path: entry.filename,
            reason: 'ack-timeout'
          });
        }, timeout);
      },
      url,
      client,
      entry.synologyId,
      entry.spaceId
    );
  }

  /** Build a thumbnail URL without persisting it in the catalog */
  private buildThumbnailUrl(
    photoId: number,
    cacheKey: string | undefined,
    spaceId: number
  ): string | null {
    const client = this.synologyManager.getClient();
    if (!client || !this.config) return null;
    // Use download path preference: ImageProcessor accepts any URL the client can fetch
    const quoted = `"${cacheKey ?? ''}"`;
    const api = 'SYNO.Foto.Thumbnail';
    const { sid } = client as unknown as { sid?: string | null };
    if (!sid) return null;
    return `${this.config.synologyUrl}/webapi/entry.cgi?api=${api}&version=2&method=get&id=${photoId}&cache_key=${quoted}&type="unit"&size="xl"&_sid=${sid}&space_id=${spaceId}`;
  }

  /**
   * Get and display the previous image
   */
  getPreviousImage(): void {
    if (this.reliablePlayback && this.playbackEngine) {
      // F17: history only – do not double-call getNextImage / do not consume the bag
      const key = this.playbackEngine.previousKey();
      if (!key) return;
      const entry = this.playbackEngine.getCatalogEntry(key);
      if (!entry) return;
      const client = this.synologyManager.getClient();
      const url = this.buildThumbnailUrl(
        entry.synologyId,
        entry.thumbCacheKey,
        entry.spaceId
      );
      this.imageProcessor?.readFile(
        entry.filename,
        (data, metadata) => {
          if (!data) return;
          this.notificationCallback('BACKGROUNDSLIDESHOW_DISPLAY_IMAGE', {
            identifier: this.config?.identifier || '',
            path: entry.filename,
            data,
            index: 0,
            total: this.playbackEngine!.getCatalogSize(),
            key,
            metadata
          } as ImageInfo);
        },
        url,
        client,
        entry.synologyId,
        entry.spaceId
      );
      return;
    }
    if (this.imageListManager) {
      this.imageListManager.getPreviousImage();
    }
    this.requestNextImage();
  }

  /**
   * Preload next batch in background when only 2 images remain
   */
  private async preloadNextBatch(): Promise<void> {
    if (!this.config || this.isLoadingNextBatch) {
      return;
    }

    this.isLoadingNextBatch = true;

    try {
      // Check if all photos from Synology have been shown
      const allShownSet = this.imageListManager.readShownImagesTracker();
      const batchSize = this.config.synologyMaxPhotos || 100;
      const currentOffset = this.imageListManager.getCurrentBatchOffset();

      // First, check for new photos (offset 0)
      const newPhotos = await this.synologyManager.fetchPhotos(
        this.config,
        0,
        true
      );

      if (newPhotos.length > 0) {
        // Filter out already shown photos
        const unseenNewPhotos = newPhotos.filter(
          (photo) => !allShownSet.has(photo.path)
        );

        if (unseenNewPhotos.length > 0) {
          Log.info(
            `Preloading ${unseenNewPhotos.length} new unseen photos in background`
          );
          this.imageListManager.prepareImageList(newPhotos, this.config, true); // Preload mode
          return;
        }
      }

      // No new unseen photos, preload next batch
      const nextOffset = currentOffset + batchSize;
      Log.info(`Preloading next batch with offset ${nextOffset} in background`);
      const nextBatchPhotos = await this.synologyManager.fetchPhotos(
        this.config,
        nextOffset,
        false
      );

      if (nextBatchPhotos.length > 0) {
        this.imageListManager.prepareImageList(
          nextBatchPhotos,
          this.config,
          true
        ); // Preload mode
      } else {
        // No more photos available - all photos from Synology have been shown
        Log.info(
          'All photos from Synology have been shown, will reset tracker when current batch ends'
        );
        // Don't reset tracker here - wait until all current images are shown
      }
    } catch (error) {
      Log.error(`Error preloading next batch: ${(error as Error).message}`);
    } finally {
      this.isLoadingNextBatch = false;
    }
  }

  // Note: refreshImageList() method removed - images are now loaded dynamically
  // when all current images have been shown

  /**
   * Pause the slideshow (IR29)
   */
  pause(): void {
    this.paused = true;
    this.timerManager?.stopAllTimers();
  }

  /**
   * Resume/start the slideshow (IR29)
   */
  play(): void {
    this.paused = false;
    const slideshowSpeed = this.config?.slideshowSpeed || 10000;
    this.timerManager?.startSlideshowTimer(() => {
      this.requestNextImage();
    }, slideshowSpeed);
  }

  /**
   * Play a video file.
   *
   * Gate 2 / F20: the previous implementation used `exec` with shell
   * interpolation of a socket-supplied path (command injection). omxplayer is
   * also unavailable on Raspberry Pi OS Bookworm. Video playback is therefore
   * disabled; the request is rejected and logged. A future Gate may re-enable
   * a vetted player via execFile + allowlisted absolute paths only.
   */
  playVideo(videoPath: unknown): void {
    Log.warn(
      `playVideo disabled for security (F20); ignoring request: ${typeof videoPath === 'string' ? 'string' : typeof videoPath}`
    );
    this.notificationCallback('BACKGROUNDSLIDESHOW_PLAY', null);
  }
}
