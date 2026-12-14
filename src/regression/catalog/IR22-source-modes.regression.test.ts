/**
 * @jest-environment node
 *
 * IR22 – album/tag/shared/all sources are accepted by scanWithClient.
 */

import PhotoCatalogService, {
  type CatalogSource
} from '../../backend/catalog/PhotoCatalogService';
import type { CatalogEntry, PageOutcome } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir22';
const entry = (id: number): CatalogEntry => ({
  key: makePhotoKey(NS, 0, id),
  synologyId: id,
  spaceId: 0,
  filename: `${id}.jpg`,
  sources: ['x']
});

describe('[IR22] catalog source modes', () => {
  test('[FIXED][IR22] album_id / general_tag_id / none pages complete', async () => {
    const sources: CatalogSource[] = [
      { kind: 'album', id: 9, paramName: 'album_id' },
      { kind: 'tag', id: 3, paramName: 'general_tag_id', spaceId: 0 },
      { kind: 'all', id: 0, paramName: 'none' }
    ];
    const seen: string[] = [];
    const client = {
      listBrowseItemPage: async (
        source: CatalogSource,
        offset: number,
        limit: number
      ): Promise<PageOutcome> => {
        seen.push(source.paramName);
        if (offset > 0) return { kind: 'end', rawCount: 0 };
        return {
          kind: 'page',
          rawCount: 1,
          items: [entry(source.id || 1)],
          skipped: 0,
          requestedLimit: limit,
          effectiveLimit: limit,
          rawRecordIds: [source.id || 1],
          reportedTotal: 1
        };
      },
      listPersonalSpacePage: jest.fn()
    };

    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scanWithClient(
      'https://nas.example.test',
      sources,
      client as never,
      { pageSize: 10 }
    );
    expect(result.status).toBe('complete');
    expect(new Set(seen)).toEqual(
      new Set(['album_id', 'general_tag_id', 'none'])
    );
    expect(result.entries.length).toBeGreaterThan(0);
  });
});
