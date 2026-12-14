/**
 * syntheticPhotos.ts
 *
 * Deterministic, fully synthetic Synology Photos records for tests.
 * Contains no real filenames, locations, people or credentials.
 */

export interface RawSynologyPhoto {
  id: number;
  type: 'photo' | 'live_photo' | 'video' | string;
  filename: string;
  time: number;
  indexed_time: number;
  additional: {
    thumbnail: {
      cache_key: string;
    };
  };
}

/** Base timestamp (seconds) for synthetic capture times: 2024-01-01T00:00:00Z */
export const SYNTHETIC_BASE_TIME = 1704067200;

/* eslint-disable no-bitwise */
/**
 * Seeded PRNG (mulberry32) for reproducible test data.
 */
export const createRng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
/* eslint-enable no-bitwise */

/**
 * Create a single synthetic photo record.
 * Higher ids are newer by default (time grows with id).
 */
export const makePhoto = (
  id: number,
  overrides: Partial<RawSynologyPhoto> = {}
): RawSynologyPhoto => {
  const time = overrides.time ?? SYNTHETIC_BASE_TIME + id * 60;
  return {
    id,
    type: 'photo',
    filename: `SYN_${String(id).padStart(6, '0')}.jpg`,
    time,
    indexed_time: time + 30,
    additional: {
      thumbnail: {
        cache_key: `${id}_${time}`
      }
    },
    ...overrides
  };
};

export interface MakePhotosOptions {
  startId?: number;
  filename?: (id: number, index: number) => string;
  type?: (id: number, index: number) => RawSynologyPhoto['type'];
}

/**
 * Create `count` photos with consecutive ids starting at `startId`.
 */
export const makePhotos = (
  count: number,
  options: MakePhotosOptions = {}
): RawSynologyPhoto[] => {
  const startId = options.startId ?? 1;
  const photos: RawSynologyPhoto[] = [];
  for (let index = 0; index < count; index++) {
    const id = startId + index;
    const overrides: Partial<RawSynologyPhoto> = {};
    if (options.filename) overrides.filename = options.filename(id, index);
    if (options.type) overrides.type = options.type(id, index);
    photos.push(makePhoto(id, overrides));
  }
  return photos;
};

/**
 * Sort newest first, the order Synology person albums are listed in by default.
 */
export const newestFirst = (photos: RawSynologyPhoto[]): RawSynologyPhoto[] =>
  [...photos].sort((a, b) => b.time - a.time || b.id - a.id);

/**
 * Generate a large synthetic catalog (e.g. 10k / 50k / 100k records) with an
 * optional share of videos and duplicated filenames.
 */
export const makeLargeCatalog = (
  count: number,
  {
    seed = 42,
    videoRatio = 0,
    duplicateFilenameRatio = 0
  }: {
    seed?: number;
    videoRatio?: number;
    duplicateFilenameRatio?: number;
  } = {}
): RawSynologyPhoto[] => {
  const rng = createRng(seed);
  return makePhotos(count, {
    type: () => (rng() < videoRatio ? 'video' : 'photo'),
    filename: (id) =>
      rng() < duplicateFilenameRatio
        ? `IMG_${String(id % 1000).padStart(4, '0')}.JPG`
        : `SYN_${String(id).padStart(6, '0')}.jpg`
  });
};
