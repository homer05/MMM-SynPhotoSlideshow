/**
 * @jest-environment node
 *
 * F01b – Overlapping person albums must dedupe by PhotoKey.
 * Fixed in Gate 2 via PhotoCatalogService. Historical evidence in git history.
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

const entry = (id: number, sourceId: number): CatalogEntry => ({
  key: makePhotoKey(NS, 0, id),
  synologyId: id,
  spaceId: 0,
  filename: `SYN_${id}.jpg`,
  sources: [`person_id:${sourceId}`]
});

const makeFetcher =
  (albums: Record<number, number[]>): PageFetcher =>
  async (source, offset, limit) => {
    const ids = albums[source.id] ?? [];
    const slice = ids.slice(offset, offset + limit);
    if (slice.length === 0) return { kind: 'end', rawCount: 0 };
    return {
      kind: 'page',
      rawCount: slice.length,
      items: slice.map((id) => entry(id, source.id)),
      skipped: 0,
      requestedLimit: limit,
      effectiveLimit: limit,
      rawRecordIds: []
    };
  };

describe('[F01b] overlapping persons (fixed)', () => {
  test('[FIXED][F01b] shared photos counted once; uniques retained', async () => {
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(
      NS,
      [person(1), person(2)],
      makeFetcher({
        1: [1, 2, 3, 10, 11],
        2: [1, 2, 3, 20, 21]
      }),
      { pageSize: 100 }
    );

    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(7);
  });
});
