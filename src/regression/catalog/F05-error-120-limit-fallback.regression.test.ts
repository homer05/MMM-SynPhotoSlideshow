/**
 * @jest-environment node
 *
 * F05 – Error 120 must shrink page size at the SAME offset (advance by rawCount).
 * Fixed in Gate 2 via PhotoCatalogService.scanOnce.
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';
import type { CatalogEntry, PageOutcome } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'testhost0001';
const TOTAL = 600;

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

describe('[F05] error 120 limit fallback (fixed)', () => {
  test('[FIXED][F05] all photos reachable when NAS caps limit (shrink at same offset)', async () => {
    const ids = Array.from({ length: TOTAL }, (_, i) => i + 1);
    let paramFired = false;
    const offsets: number[] = [];
    const limits: number[] = [];

    const fetch: PageFetcher = async (_source, offset, limit) => {
      offsets.push(offset);
      limits.push(limit);
      if (!paramFired && limit > 100) {
        paramFired = true;
        return { kind: 'error', reason: 'param', code: 120 } as PageOutcome;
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

    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 200
    });

    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(TOTAL);
    expect(limits[0]).toBe(200);
    expect(limits[1]).toBe(100);
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBe(0);
  });
});
