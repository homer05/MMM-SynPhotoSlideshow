/**
 * @jest-environment node
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from './PhotoCatalogService';
import type { CatalogEntry, PageOutcome } from '../playback/types';
import { makePhotoKey } from '../playback/photoKey';

jest.mock('../Logger');

const NS = 'testhost0001';
const person = (id: number): CatalogSource => ({
  kind: 'person',
  id,
  paramName: 'person_id'
});

const entry = (id: number, source: string): CatalogEntry => ({
  key: makePhotoKey(NS, 0, id),
  synologyId: id,
  spaceId: 0,
  filename: `SYN_${id}.jpg`,
  sources: [source]
});

/** In-memory album pages keyed by person id */
const makeFetcher = (
  albums: Record<number, number[]>,
  options: {
    pageSize?: number;
    failAt?: { id: number; offset: number; reason: PageOutcome };
    forceParamErrorOnce?: { id: number };
  } = {}
): PageFetcher => {
  const pageSize = options.pageSize ?? 100;
  let paramFired = false;
  return async (source, offset, limit) => {
    if (
      options.forceParamErrorOnce &&
      options.forceParamErrorOnce.id === source.id &&
      !paramFired &&
      limit > 50
    ) {
      paramFired = true;
      return { kind: 'error', reason: 'param', code: 120 };
    }
    if (
      options.failAt &&
      options.failAt.id === source.id &&
      options.failAt.offset === offset
    ) {
      return options.failAt.reason;
    }
    const ids = albums[source.id] ?? [];
    const slice = ids.slice(offset, offset + limit);
    if (slice.length === 0) return { kind: 'end', rawCount: 0 };
    return {
      kind: 'page',
      rawCount: slice.length,
      items: slice.map((id) => entry(id, `${source.paramName}:${source.id}`)),
      skipped: 0,
      requestedLimit: limit,
      effectiveLimit: Math.min(limit, pageSize),
      rawRecordIds: slice
    };
  };
};

describe('PhotoCatalogService', () => {
  test('unions two persons without truncating (F01)', async () => {
    const a = Array.from({ length: 4000 }, (_, i) => i + 1);
    const b = Array.from({ length: 4000 }, (_, i) => i + 10001);
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(
      NS,
      [person(1), person(2)],
      makeFetcher({ 1: a, 2: b }, { pageSize: 500 }),
      { pageSize: 500 }
    );

    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(8000);
  });

  test('dedupes overlapping persons (F01b)', async () => {
    const shared = [1, 2, 3];
    const onlyA = [10, 11];
    const onlyB = [20, 21];
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(
      NS,
      [person(1), person(2)],
      makeFetcher({
        1: [...shared, ...onlyA],
        2: [...shared, ...onlyB]
      }),
      { pageSize: 100 }
    );

    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(7);
  });

  test('error 120 shrinks page size at same offset (F05)', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const offsets: number[] = [];
    const limits: number[] = [];
    const base = makeFetcher({ 1: ids }, { forceParamErrorOnce: { id: 1 } });
    const fetch: PageFetcher = async (source, offset, limit) => {
      offsets.push(offset);
      limits.push(limit);
      return base(source, offset, limit);
    };
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 100
    });

    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(120);
    expect(limits[0]).toBe(100);
    expect(limits[1]).toBe(50); // halved after param error
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBe(0); // same offset
  });

  test('transient mid-scan yields partial and does not replace catalog', async () => {
    let saved = false;
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => {
        saved = true;
      },
      filePath: ''
    } as never);
    const ids = Array.from({ length: 300 }, (_, i) => i + 1);

    const result = await service.scan(
      NS,
      [person(1)],
      makeFetcher(
        { 1: ids },
        {
          failAt: {
            id: 1,
            offset: 100,
            reason: { kind: 'error', reason: 'transient', message: 'boom' }
          }
        }
      ),
      { pageSize: 100 }
    );

    expect(result.status).toBe('partial');
    expect(saved).toBe(false);
    expect(service.getActive()).toBeNull();
  });

  test('empty source list is a failed scan (IR22)', async () => {
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);
    const result = await service.scan(NS, [], makeFetcher({}), {});
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('no-sources-configured');
  });

  test('video-only pages with distinct raw ids complete (IR16)', async () => {
    const service = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);
    let page = 0;
    const fetch: PageFetcher = async (_s, offset, limit) => {
      if (page >= 2) return { kind: 'end', rawCount: 0 };
      const rawRecordIds = page === 0 ? [101, 102] : [103, 104];
      page += 1;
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
    const result = await service.scan(NS, [person(1)], fetch, { pageSize: 2 });
    expect(result.status).toBe('complete');
    expect(result.entries).toHaveLength(0);
    expect(result.stats[0].rawRecords).toBe(4);
  });
});
