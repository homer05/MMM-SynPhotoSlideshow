/**
 * @jest-environment node
 *
 * F01 – Photos are lost when multiple person filters are configured.
 *
 * SynologyPhotosClient.fetchPhotosByPersonalSpaceAlbums() requests every
 * person with the same offset, merges, sorts by date, truncates the merged
 * result to SYNOLOGY_MAX_PHOTOS and only then deduplicates. Truncated photos
 * are never requested again because the caller advances the offset by the
 * batch size.
 */

jest.mock('axios');
jest.mock('../../backend/Logger');

import axios from 'axios';
import SynologyManager from '../../backend/SynologyManager';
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

/**
 * Replays the current runtime paging strategy: offset += SYNOLOGY_MAX_PHOTOS
 * until an empty result is returned (SlideshowController.preloadNextBatch).
 */
const collectAllPagesLikeRuntime = async (): Promise<Set<number>> => {
  const config = makeConfig({
    synologyPersonIds: [PERSON_A, PERSON_B],
    synologyMaxPhotos: BATCH
  });
  const manager = new SynologyManager();
  const seen = new Set<number>();
  for (let offset = 0; offset < 100 * BATCH; offset += BATCH) {
    const photos = await manager.fetchPhotos(config, offset, false);
    if (photos.length === 0) break;
    for (const photo of photos) seen.add(photo.synologyId as number);
  }
  return seen;
};

describe('[F01] multi-person pagination', () => {
  let nas: FakeSynologyNas;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas();
    // Person A: 4000 older photos (ids 1..4000), person B: 4000 newer photos
    nas.addPerson(PERSON_A, newestFirst(makePhotos(4000, { startId: 1 })));
    nas.addPerson(PERSON_B, newestFirst(makePhotos(4000, { startId: 10001 })));
    nas.install(axios.get as jest.Mock);
  });

  regressionTest(
    '[REGRESSION][F01] union of all person albums is complete (8000 unique photos)',
    async () => {
      const seen = await collectAllPagesLikeRuntime();
      expect(seen.size).toBe(8000);
    }
  );

  test('[EVIDENCE][F01] current behaviour loses the 3000 newest photos of person A', async () => {
    const seen = await collectAllPagesLikeRuntime();

    expect(seen.size).toBe(5000);
    const lostFromA = makePhotos(4000, { startId: 1 })
      .map((p) => p.id)
      .filter((id) => !seen.has(id));
    expect(lostFromA).toHaveLength(3000);
    // The lost ids are exactly A's first API page (newest 3000: ids 1001..4000)
    expect(Math.min(...lostFromA)).toBe(1001);
    expect(Math.max(...lostFromA)).toBe(4000);
  });
});
