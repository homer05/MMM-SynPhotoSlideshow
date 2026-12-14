/**
 * @jest-environment node
 *
 * F05 – Error 120 fallback shrinks the page size but not the offset step.
 *
 * When the NAS rejects `limit=SYNOLOGY_MAX_PHOTOS` with error 120,
 * tryFetchPersonalSpaceAlbum() retries the same offset with `limit=500`.
 * The caller still advances the offset by SYNOLOGY_MAX_PHOTOS (3000), so
 * 2500 of every 3000 photos are never requested.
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

const PERSON = 101;
const BATCH = 3000;
const TOTAL = 6000;

const config = makeConfig({
  synologyPersonIds: [PERSON],
  synologyMaxPhotos: BATCH
});

const collectAllPagesLikeRuntime = async (): Promise<Set<number>> => {
  const manager = new SynologyManager();
  const seen = new Set<number>();
  for (let offset = 0; offset < 100 * BATCH; offset += BATCH) {
    const photos = await manager.fetchPhotos(config, offset, false);
    if (photos.length === 0) break;
    for (const photo of photos) seen.add(photo.synologyId as number);
  }
  return seen;
};

describe('[F05] error 120 limit fallback', () => {
  let nas: FakeSynologyNas;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas({ maxLimit: 500 });
    nas.addPerson(PERSON, newestFirst(makePhotos(TOTAL, { startId: 1 })));
    nas.install(axios.get as jest.Mock);
  });

  regressionTest(
    '[REGRESSION][F05] all 6000 photos are reachable when the NAS caps limit at 500',
    async () => {
      const seen = await collectAllPagesLikeRuntime();
      expect(seen.size).toBe(TOTAL);
    }
  );

  test('[EVIDENCE][F05] only 1000 of 6000 photos are reachable, 5000 skipped', async () => {
    const seen = await collectAllPagesLikeRuntime();

    expect(seen.size).toBe(1000);
    // Reached: ids 5501..6000 (offset 0, limit 500) and 2501..3000 (offset 3000, limit 500)
    const reached = [...seen].sort((a, b) => a - b);
    expect(reached[0]).toBe(2501);
    expect(reached[499]).toBe(3000);
    expect(reached[500]).toBe(5501);
    expect(reached[999]).toBe(6000);

    const pages = nas
      .listRequests(PERSON)
      .map((r) => `${r.params.offset}/${r.params.limit}`);
    expect(pages).toEqual([
      '0/3000',
      '0/500',
      '3000/3000',
      '3000/500',
      '6000/3000',
      '6000/500'
    ]);
  });
});
