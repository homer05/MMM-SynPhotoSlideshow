/**
 * @jest-environment node
 *
 * IR17 – Independent repro: delete during pagination with reportedTotal drift.
 * Initial [1..6], pageSize=2, page1=[1,2] total=6; delete 1; later pages total=5
 * must not complete as {1,2,4,5,6}.
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';
import type { CatalogEntry } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir17b';
const person = (id: number): CatalogSource => ({
  kind: 'person',
  id,
  paramName: 'person_id'
});

const entry = (id: number): CatalogEntry => ({
  key: makePhotoKey(NS, 0, id),
  synologyId: id,
  spaceId: 0,
  filename: `${id}.jpg`,
  sources: ['person:1']
});

describe('[IR17] reportedTotal drift on delete', () => {
  test('[FIXED][IR17] total change between pages → inconsistent (not complete with holes)', async () => {
    let calls = 0;
    // Simulate offset paging after deleting id 1 between page 1 and 2
    const fetch: PageFetcher = async (_s, offset, limit) => {
      calls += 1;
      if (offset === 0) {
        return {
          kind: 'page',
          rawCount: 2,
          items: [entry(1), entry(2)],
          skipped: 0,
          requestedLimit: limit,
          effectiveLimit: limit,
          rawRecordIds: [1, 2],
          reportedTotal: 6
        };
      }
      if (offset === 2) {
        return {
          kind: 'page',
          rawCount: 2,
          items: [entry(4), entry(5)],
          skipped: 0,
          requestedLimit: limit,
          effectiveLimit: limit,
          rawRecordIds: [4, 5],
          reportedTotal: 5
        };
      }
      if (offset === 4) {
        return {
          kind: 'page',
          rawCount: 1,
          items: [entry(6)],
          skipped: 0,
          requestedLimit: limit,
          effectiveLimit: limit,
          rawRecordIds: [6],
          reportedTotal: 5
        };
      }
      return { kind: 'end', rawCount: 0 };
    };

    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 2,
      maxInconsistencyRetries: 0
    });

    expect(result.status).toBe('inconsistent');
    expect(result.entries.map((e) => e.synologyId).sort()).not.toEqual([
      1, 2, 4, 5, 6
    ]);
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
