/**
 * @jest-environment node
 *
 * F19 – Changing album during pagination is detected as inconsistent / retried.
 * Fixed in Gate 2: repeated page signatures → status inconsistent; only complete
 * scans replace the active catalog. Empty page alone is not a consistency proof
 * when pages repeat.
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';
import type { CatalogEntry } from '../../backend/playback/types';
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

describe('[F19] changing album during pagination (fixed)', () => {
  test('[FIXED][F19] repeated page at same offset marks scan inconsistent', async () => {
    let calls = 0;
    const fetch: PageFetcher = async (_s, offset, limit) => {
      calls += 1;
      // Always return the same first page ids even when offset advances
      const ids = [1, 2, 3].slice(0, limit);
      if (offset > 0 && calls > 2) {
        // second page looks identical to first → repeated signature after offset bump
      }
      return {
        kind: 'page',
        rawCount: ids.length,
        items: ids.map(entry),
        skipped: 0,
        requestedLimit: limit,
        effectiveLimit: limit,
        rawRecordIds: []
      };
    };

    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 3,
      maxInconsistencyRetries: 0
    });

    expect(result.status).toBe('inconsistent');
    expect(service.getActive()).toBeNull();
  });

  test('[FIXED][F19] stable album completes without inconsistency', async () => {
    const ids = Array.from({ length: 9 }, (_, i) => i + 1);
    const fetch: PageFetcher = async (_s, offset, limit) => {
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

    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 3
    });
    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(9);
  });
});
