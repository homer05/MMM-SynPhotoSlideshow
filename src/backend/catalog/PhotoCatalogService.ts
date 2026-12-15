/**
 * PhotoCatalogService – full per-source paginated catalog scan.
 *
 * Owns the scan loop. Only a ScanResult with status `complete` may replace the
 * active catalog. Partial / failed / inconsistent scans keep the last valid
 * snapshot (IR04).
 */

import { createHash } from 'node:crypto';
import Log from '../Logger';
import type SynologyPhotosClient from '../SynologyPhotosClient';
import { makePhotoKey, sourceNamespace } from '../playback/photoKey';
import type {
  CatalogEntry,
  CatalogSnapshot,
  PageOutcome,
  PhotoKey,
  ScanResult,
  SourceStats
} from '../playback/types';
import CatalogStore from './CatalogStore';

export interface CatalogSource {
  kind: 'person' | 'concept' | 'geocoding' | 'tag' | 'album' | 'shared' | 'all';
  id: number;
  paramName:
    | 'person_id'
    | 'concept_id'
    | 'geocoding_id'
    | 'general_tag_id'
    | 'album_id'
    | 'none';
  /** Shared / team space id when required (tags) */
  spaceId?: number;
}

export interface CatalogScanOptions {
  pageSize: number;
  /** 0 = unlimited */
  catalogLimit: number;
  maxInconsistencyRetries?: number;
}

export type PageFetcher = (
  source: CatalogSource,
  offset: number,
  limit: number
) => Promise<PageOutcome>;

const DEFAULT_OPTIONS: CatalogScanOptions = {
  pageSize: 500,
  catalogLimit: 0,
  maxInconsistencyRetries: 2
};

const fingerprintOf = (keys: string[]): string => {
  const hash = createHash('sha256');
  for (const key of [...keys].sort()) hash.update(key);
  hash.update(String(keys.length));
  return hash.digest('hex').slice(0, 16);
};

export default class PhotoCatalogService {
  private readonly store: CatalogStore;

  private active: CatalogSnapshot | null = null;

  /** Bound at controller start – stamped onto saved catalogs (IR35) */
  private sourceFingerprint: string | undefined;

  constructor(store?: CatalogStore) {
    this.store = store ?? new CatalogStore();
  }

  setSourceFingerprint(fingerprint: string): void {
    this.sourceFingerprint = fingerprint;
  }

  async loadActive(
    expectedSourceFingerprint?: string
  ): Promise<CatalogSnapshot | null> {
    this.active = await this.store.load(
      expectedSourceFingerprint ?? this.sourceFingerprint
    );
    return this.active;
  }

  getActive(): CatalogSnapshot | null {
    return this.active;
  }

  /**
   * Run a full multi-source scan. Only replaces the active catalog on `complete`.
   */
  async scan(
    sourceNs: string,
    sources: CatalogSource[],
    fetchPage: PageFetcher,
    options: Partial<CatalogScanOptions> = {}
  ): Promise<ScanResult> {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const maxAttempts = (opts.maxInconsistencyRetries ?? 2) + 1;
    let last: ScanResult | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      last = await this.scanOnce(sourceNs, sources, fetchPage, opts);
      if (last.status === 'complete' || last.status === 'failed') break;
      if (last.status === 'inconsistent' && attempt < maxAttempts) {
        Log.warn(
          `Catalog scan inconsistent (${last.reason ?? 'unknown'}); retry ${attempt}/${maxAttempts}`
        );
        continue;
      }
      break;
    }

    if (!last) {
      return {
        status: 'failed',
        entries: [],
        stats: [],
        fingerprint: '',
        scannedAt: Date.now(),
        reason: 'no-scan'
      };
    }

    if (last.status === 'complete') {
      const snapshot: CatalogSnapshot = {
        schemaVersion: 1,
        fingerprint: last.fingerprint,
        scannedAt: last.scannedAt,
        sourceNs,
        entries: last.entries,
        stats: last.stats,
        sourceFingerprint: this.sourceFingerprint
      };
      await this.store.save(snapshot);
      this.active = snapshot;
      this.logSummary(last);
    } else {
      Log.warn(
        `Catalog scan not applied (status=${last.status}): ${last.reason ?? ''}`
      );
    }

    return last;
  }

  /**
   * Convenience: build sources from a ModuleConfig-like object and a client
   * that exposes listPersonalSpacePage.
   */
  async scanWithClient(
    synologyUrl: string,
    sources: CatalogSource[],
    client: Pick<
      SynologyPhotosClient,
      'listBrowseItemPage' | 'listPersonalSpacePage'
    >,
    options?: Partial<CatalogScanOptions>
  ): Promise<ScanResult> {
    const sourceNs = sourceNamespace(synologyUrl);
    return this.scan(
      sourceNs,
      sources,
      (source, offset, limit) => {
        if (typeof client.listBrowseItemPage === 'function') {
          return client.listBrowseItemPage(source, offset, limit, sourceNs);
        }
        if (
          source.paramName !== 'person_id' &&
          source.paramName !== 'concept_id' &&
          source.paramName !== 'geocoding_id'
        ) {
          return Promise.resolve({
            kind: 'error' as const,
            reason: 'param' as const,
            message: `unsupported source param ${source.paramName}`
          });
        }
        return client.listPersonalSpacePage(
          source.id,
          source.paramName,
          offset,
          limit,
          sourceNs
        );
      },
      options
    );
  }

  // eslint-disable-next-line max-lines-per-function, complexity -- paging + IR16/IR17 checks kept together
  private async scanOnce(
    sourceNs: string,
    sources: CatalogSource[],
    fetchPage: PageFetcher,
    opts: CatalogScanOptions
  ): Promise<ScanResult> {
    const byKey = new Map<PhotoKey, CatalogEntry>();
    const stats: SourceStats[] = [];
    const scannedAt = Date.now();

    if (sources.length === 0) {
      // IR22: empty source list is not a valid complete empty catalog when the
      // caller expected configured albums/tags (caller must pass explicit sources).
      return {
        status: 'failed',
        entries: [],
        stats: [],
        fingerprint: fingerprintOf([]),
        scannedAt,
        reason: 'no-sources-configured'
      };
    }

    for (const source of sources) {
      const sourceStat: SourceStats = {
        source: `${source.kind}:${source.id}`,
        kind: source.kind,
        sourceId: source.id,
        pages: 0,
        rawRecords: 0,
        filteredRecords: 0,
        duplicateRecords: 0
      };

      let offset = 0;
      let limit = opts.pageSize;
      const seenPageSignatures = new Set<string>();
      /** Ids already returned by this source (detect shifting albums / F19) */
      const seenSourceIds = new Set<number>();
      /** IR17 – first observed API total; drift between pages ⇒ inconsistent */
      let baselineReportedTotal: number | undefined;

      for (;;) {
        if (opts.catalogLimit > 0 && byKey.size >= opts.catalogLimit) break;

        let outcome = await fetchPage(source, offset, limit);

        // Error 120 / param: shrink page size at the SAME offset (F05)
        while (
          outcome.kind === 'error' &&
          outcome.reason === 'param' &&
          limit > 50
        ) {
          limit = Math.max(50, Math.floor(limit / 2));
          Log.info(
            `Catalog page size reduced to ${limit} for ${sourceStat.source} at offset ${offset}`
          );
          outcome = await fetchPage(source, offset, limit);
        }

        if (outcome.kind === 'error') {
          if (outcome.reason === 'session' || outcome.reason === 'auth') {
            return {
              status: 'failed',
              entries: [...byKey.values()],
              stats: [...stats, sourceStat],
              fingerprint: fingerprintOf([...byKey.keys()]),
              scannedAt,
              reason: `${outcome.reason}:${outcome.code ?? ''}`
            };
          }
          return {
            status: 'partial',
            entries: [...byKey.values()],
            stats: [...stats, sourceStat],
            fingerprint: fingerprintOf([...byKey.keys()]),
            scannedAt,
            reason: `transient at ${sourceStat.source} offset ${offset}: ${outcome.message ?? outcome.code ?? ''}`
          };
        }

        if (outcome.kind === 'end' || outcome.rawCount === 0) {
          // IR17 – end coverage: unique raw ids must match last known total
          if (
            typeof baselineReportedTotal === 'number' &&
            seenSourceIds.size !== baselineReportedTotal
          ) {
            return {
              status: 'inconsistent',
              entries: [...byKey.values()],
              stats: [...stats, sourceStat],
              fingerprint: fingerprintOf([...byKey.keys()]),
              scannedAt,
              reason: `coverage-mismatch ${sourceStat.source} seen=${seenSourceIds.size} total=${baselineReportedTotal}`
            };
          }
          break;
        }

        sourceStat.pages += 1;
        sourceStat.rawRecords += outcome.rawCount;
        sourceStat.filteredRecords += outcome.items.length;
        sourceStat.duplicateRecords += Math.max(
          0,
          outcome.rawCount - outcome.items.length - outcome.skipped
        );

        // IR16: repeated-page detection uses RAW record ids (videos included),
        // never the filtered photo-only list (empty photo pages are legitimate).
        const rawIds =
          outcome.rawRecordIds?.length > 0
            ? outcome.rawRecordIds
            : outcome.items.map((i) => i.synologyId);
        const signature = rawIds.join(',');
        const overlap = rawIds.some((id) => seenSourceIds.has(id));
        if (
          signature.length > 0 &&
          (seenPageSignatures.has(signature) || (offset > 0 && overlap))
        ) {
          return {
            status: 'inconsistent',
            entries: [...byKey.values()],
            stats: [...stats, sourceStat],
            fingerprint: fingerprintOf([...byKey.keys()]),
            scannedAt,
            reason: `repeated-page ${sourceStat.source} offset ${offset}`
          };
        }
        if (signature.length > 0) {
          seenPageSignatures.add(signature);
        }
        for (const id of rawIds) seenSourceIds.add(id);

        // IR17: reported total must be stable across pages; size must not exceed it.
        if (typeof outcome.reportedTotal === 'number') {
          if (baselineReportedTotal === undefined) {
            baselineReportedTotal = outcome.reportedTotal;
          } else if (outcome.reportedTotal !== baselineReportedTotal) {
            return {
              status: 'inconsistent',
              entries: [...byKey.values()],
              stats: [...stats, sourceStat],
              fingerprint: fingerprintOf([...byKey.keys()]),
              scannedAt,
              reason: `total-changed ${sourceStat.source} was=${baselineReportedTotal} now=${outcome.reportedTotal} offset=${offset}`
            };
          }
          if (seenSourceIds.size > outcome.reportedTotal) {
            return {
              status: 'inconsistent',
              entries: [...byKey.values()],
              stats: [...stats, sourceStat],
              fingerprint: fingerprintOf([...byKey.keys()]),
              scannedAt,
              reason: `total-drift ${sourceStat.source} seen=${seenSourceIds.size} total=${outcome.reportedTotal}`
            };
          }
        }

        for (const item of outcome.items) {
          const key =
            item.key || makePhotoKey(sourceNs, item.spaceId, item.synologyId);
          const existing = byKey.get(key);
          if (existing) {
            sourceStat.duplicateRecords += 1;
            if (!existing.sources.includes(sourceStat.source)) {
              existing.sources.push(sourceStat.source);
            }
          } else {
            byKey.set(key, {
              ...item,
              key,
              sources: item.sources?.length ? item.sources : [sourceStat.source]
            });
          }
          if (opts.catalogLimit > 0 && byKey.size >= opts.catalogLimit) break;
        }

        // Advance by RAW count, never by filtered/deduped (F05/F01)
        offset += outcome.rawCount;
      }

      stats.push(sourceStat);
    }

    const entries = [...byKey.values()];
    return {
      status: 'complete',
      entries,
      stats,
      fingerprint: fingerprintOf(entries.map((e) => e.key)),
      scannedAt
    };
  }

  private logSummary(result: ScanResult): void {
    const raw = result.stats.reduce((sum, s) => sum + s.rawRecords, 0);
    const dupes = result.stats.reduce((sum, s) => sum + s.duplicateRecords, 0);
    Log.info(`[CATALOG] Sources: ${result.stats.length}`);
    Log.info(`[CATALOG] Raw records: ${raw}`);
    Log.info(`[CATALOG] Duplicate records: ${dupes}`);
    Log.info(`[CATALOG] Unique photos: ${result.entries.length}`);
  }
}

export { sourceNamespace };
