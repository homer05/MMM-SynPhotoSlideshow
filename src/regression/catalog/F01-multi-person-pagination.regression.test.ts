/**
 * @jest-environment node
 *
 * F01 – Multi-person pagination must return the union of all person albums.
 * Fixed in Gate 2 via PhotoCatalogService (per-source paging + union).
 * Historical evidence of the truncated-merge bug: git history before Gate 2.
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';
import type { CatalogEntry } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'testhost0001';
const PERSON_A = 101;
const PERSON_B = 202;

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

describe('[F01] multi-person pagination (fixed)', () => {
  test('[FIXED][F01] union of all person albums is complete (8000 unique photos)', async () => {
    const a = Array.from({ length: 4000 }, (_, i) => i + 1);
    const b = Array.from({ length: 4000 }, (_, i) => i + 10001);
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(
      NS,
      [person(PERSON_A), person(PERSON_B)],
      makeFetcher({ [PERSON_A]: a, [PERSON_B]: b }),
      { pageSize: 500 }
    );

    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(8000);
    expect(new Set(result.entries.map((e) => e.synologyId)).size).toBe(8000);
  });
});
