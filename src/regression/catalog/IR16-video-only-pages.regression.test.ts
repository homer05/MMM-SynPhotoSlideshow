/**
 * @jest-environment node
 *
 * IR16 – Video-only API pages must not look like a repeated empty photo page.
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';

jest.mock('../../backend/Logger');

const person = (id: number): CatalogSource => ({
  kind: 'person',
  id,
  paramName: 'person_id'
});

describe('[IR16] video-only pagination pages', () => {
  test('[FIXED][IR16] two video-only pages with distinct raw ids → complete', async () => {
    let calls = 0;
    const fetch: PageFetcher = async (_s, _offset, limit) => {
      calls += 1;
      if (calls > 2) return { kind: 'end', rawCount: 0 };
      const rawRecordIds = calls === 1 ? [10, 11] : [12, 13];
      return {
        kind: 'page',
        rawCount: rawRecordIds.length,
        items: [],
        skipped: rawRecordIds.length,
        requestedLimit: limit,
        effectiveLimit: limit,
        rawRecordIds
      };
    };
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);
    const result = await service.scan('ns', [person(1)], fetch, {
      pageSize: 2
    });
    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(0);
  });
});
