/**
 * @jest-environment node
 *
 * F07 – Failed / partial scans must not replace the active catalog.
 * Fixed in Gate 2: only status===complete calls CatalogStore.save.
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';
import type {
  CatalogEntry,
  CatalogSnapshot
} from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'testhost0001';

const person = (id: number): CatalogSource => ({
  kind: 'person',
  id,
  paramName: 'person_id'
});

const entry = (id: number): CatalogEntry => ({
  key: makePhotoKey(NS, 0, id),
  synologyId: id,
  spaceId: 0,
  filename: `SYN_${id}.jpg`,
  sources: ['person_id:1']
});

describe('[F07] errors vs empty catalog (fixed)', () => {
  test('[FIXED][F07a] auth failure yields failed scan and does not save', async () => {
    let saved: CatalogSnapshot | null = null;
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async (s: CatalogSnapshot) => {
        saved = s;
      },
      filePath: ''
    } as never);

    const fetch: PageFetcher = async () => ({
      kind: 'error',
      reason: 'auth',
      code: 400
    });

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 100
    });
    expect(result.status).toBe('failed');
    expect(saved).toBeNull();
    expect(service.getActive()).toBeNull();
  });

  test('[FIXED][F07b] transient mid-scan yields partial and keeps prior catalog', async () => {
    const prior: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'prior',
      scannedAt: 1,
      sourceNs: NS,
      entries: [entry(99)],
      stats: []
    };
    let saved: CatalogSnapshot | null = prior;
    const service = new PhotoCatalogService({
      load: async () => prior,
      save: async (s: CatalogSnapshot) => {
        saved = s;
      },
      filePath: ''
    } as never);
    await service.loadActive();

    const ids = Array.from({ length: 300 }, (_, i) => i + 1);
    const fetch: PageFetcher = async (_s, offset, limit) => {
      if (offset === 100) {
        return { kind: 'error', reason: 'transient', message: 'ECONNRESET' };
      }
      const slice = ids.slice(offset, offset + limit);
      if (slice.length === 0) return { kind: 'end', rawCount: 0 };
      return {
        kind: 'page',
        rawCount: slice.length,
        items: slice.map(entry),
        skipped: 0,
        requestedLimit: limit,
        effectiveLimit: limit,
        rawRecordIds: []
      };
    };

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 100
    });
    expect(result.status).toBe('partial');
    expect(saved?.fingerprint).toBe('prior');
    expect(service.getActive()?.entries).toHaveLength(1);
  });

  test('[FIXED][F07c] empty complete scan is allowed and distinct from failure', async () => {
    let saved = false;
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => {
        saved = true;
      },
      filePath: ''
    } as never);
    const fetch: PageFetcher = async () => ({ kind: 'end', rawCount: 0 });
    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 100
    });
    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(0);
    expect(saved).toBe(true);
  });
});
