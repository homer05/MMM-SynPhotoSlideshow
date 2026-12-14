/**
 * @jest-environment node
 *
 * F01b – Multi-person pagination with overlapping person albums of different
 * sizes (variant of F01).
 *
 * Person A has 5000 photos, person B has 800 photos of which 400 also appear
 * in A (shared photos, e.g. both persons in the same picture). Every person
 * is requested with the same offset, the merged list is sorted and truncated
 * to SYNOLOGY_MAX_PHOTOS and only afterwards deduplicated. The shared photos
 * occupy two slots each in the truncated batch, so the batch shrinks below
 * the batch size and the truncated tail of A's page is never requested again.
 */

jest.mock('axios');
jest.mock('../../backend/Logger');

import axios from 'axios';
import SynologyManager from '../../backend/SynologyManager';
import type { PhotoItem } from '../../types';
import { makeConfig } from '../../test-utils/config';
import { regressionTest } from '../../test-utils/regression';
import { FakeSynologyNas } from '../../test-utils/synology/FakeSynologyNas';
import {
  makePhotos,
  newestFirst
} from '../../test-utils/synology/syntheticPhotos';

const PERSON_A = 101;
const PERSON_B = 202;
const BATCH = 3000;

// Person A: ids 1..5000. Person B: A's 400 newest (4601..5000) + 400 own (20001..20400)
const PHOTOS_A = makePhotos(5000, { startId: 1 });
const SHARED = PHOTOS_A.filter((p) => p.id > 4600);
const ONLY_B = makePhotos(400, { startId: 20001 });
const EXPECTED_UNIQUE = 5000 + 400;

const config = makeConfig({
  synologyPersonIds: [PERSON_A, PERSON_B],
  synologyMaxPhotos: BATCH
});

const ids = (photos: PhotoItem[]): number[] =>
  photos.map((p) => p.synologyId as number);

/** Runtime paging strategy: offset += SYNOLOGY_MAX_PHOTOS until an empty batch */
const collectAllPagesLikeRuntime = async (): Promise<{
  seen: Set<number>;
  batches: number[][];
}> => {
  const manager = new SynologyManager();
  const seen = new Set<number>();
  const batches: number[][] = [];
  for (let offset = 0; offset < 100 * BATCH; offset += BATCH) {
    const photos = await manager.fetchPhotos(config, offset, false);
    if (photos.length === 0) break;
    batches.push(ids(photos));
    for (const id of ids(photos)) seen.add(id);
  }
  return { seen, batches };
};

describe('[F01b] overlapping person albums with different sizes', () => {
  let nas: FakeSynologyNas;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas();
    nas.addPerson(PERSON_A, newestFirst(PHOTOS_A));
    nas.addPerson(PERSON_B, newestFirst([...SHARED, ...ONLY_B]));
    nas.install(axios.get as jest.Mock);
  });

  regressionTest(
    '[REGRESSION][F01b] union of overlapping person albums is complete (5400 unique photos)',
    async () => {
      const { seen } = await collectAllPagesLikeRuntime();
      expect(seen.size).toBe(EXPECTED_UNIQUE);
    }
  );

  regressionTest(
    '[REGRESSION][F01b] first batch is filled with 3000 unique photos while more exist',
    async () => {
      const first = await new SynologyManager().fetchPhotos(config, 0, false);
      expect(new Set(ids(first)).size).toBe(BATCH);
    }
  );

  test('[EVIDENCE][F01b] dedupe after truncation shrinks first batch to 2600 unique photos', async () => {
    const first = await new SynologyManager().fetchPhotos(config, 0, false);

    // API delivered 3000 (A) + 800 (B) = 3800 entries; 3000 kept, 400 shared photos counted twice
    expect(nas.listRequests(PERSON_A)[0].params.limit).toBe('3000');
    expect(first).toHaveLength(2600);
    expect(new Set(ids(first)).size).toBe(2600);
  });

  test('[EVIDENCE][F01b] current behaviour reaches 4600 of 5400 photos, ids 2001..2800 of A lost', async () => {
    const { seen, batches } = await collectAllPagesLikeRuntime();

    expect(batches.map((b) => b.length)).toEqual([2600, 2000]);
    expect(seen.size).toBe(4600);

    const lost = [...PHOTOS_A, ...ONLY_B]
      .map((p) => p.id)
      .filter((id) => !seen.has(id));
    expect(lost).toHaveLength(800);
    expect(Math.min(...lost)).toBe(2001);
    expect(Math.max(...lost)).toBe(2800);
    // Every photo of the small album B is reached, the loss is entirely in A
    expect(ONLY_B.every((p) => seen.has(p.id))).toBe(true);
  });
});
