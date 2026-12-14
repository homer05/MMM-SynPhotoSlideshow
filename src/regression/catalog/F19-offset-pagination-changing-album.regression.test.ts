/**
 * @jest-environment node
 *
 * F19 – Offset pagination over a changing album.
 *
 * Batches are fetched with `offset/limit` against a live album. When photos
 * are added to the top of the album (new uploads, newest first) between two
 * batch requests, every later offset shifts and items of the previous page
 * are returned again. When photos are removed between requests, items slide
 * into an offset range that was already consumed and are skipped.
 */

jest.mock('axios');
jest.mock('../../backend/Logger');

import axios from 'axios';
import SynologyManager from '../../backend/SynologyManager';
import { makeConfig } from '../../test-utils/config';
import { regressionTest } from '../../test-utils/regression';
import { FakeSynologyNas } from '../../test-utils/synology/FakeSynologyNas';
import {
  makePhoto,
  makePhotos,
  newestFirst
} from '../../test-utils/synology/syntheticPhotos';

const PERSON = 101;
const BATCH = 1000;
const TOTAL = 3000;
const CHANGED = 5;

const config = makeConfig({
  synologyPersonIds: [PERSON],
  synologyMaxPhotos: BATCH
});

interface ScanResult {
  returned: number[];
  unique: Set<number>;
}

/** Runtime paging; `between` runs after the first batch has been fetched */
const scan = async (between: () => void): Promise<ScanResult> => {
  const manager = new SynologyManager();
  const returned: number[] = [];
  for (let offset = 0; offset < 100 * BATCH; offset += BATCH) {
    const photos = await manager.fetchPhotos(config, offset, false);
    if (photos.length === 0) break;
    returned.push(...photos.map((p) => p.synologyId as number));
    if (offset === 0) between();
  }
  return { returned, unique: new Set(returned) };
};

describe('[F19] offset pagination over a changing album', () => {
  let nas: FakeSynologyNas;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas();
    // ids 1..3000, listed newest first: page 1 = 3000..2001
    nas.addPerson(PERSON, newestFirst(makePhotos(TOTAL, { startId: 1 })));
    nas.install(axios.get as jest.Mock);
  });

  describe('new photos inserted at the front', () => {
    const insertNew = (): void => {
      for (let i = 1; i <= CHANGED; i++) {
        nas.insertAtFront(PERSON, makePhoto(9000 + i));
      }
    };

    regressionTest(
      '[REGRESSION][F19] no photo is returned twice within one scan',
      async () => {
        const { returned, unique } = await scan(insertNew);
        expect(returned.length - unique.size).toBe(0);
      }
    );

    test('[EVIDENCE][F19] 5 inserts after page 1 -> 3005 items returned, 3000 unique, ids 2001..2005 twice', async () => {
      const { returned, unique } = await scan(insertNew);

      expect(returned).toHaveLength(3005);
      expect(unique.size).toBe(3000);
      const twice = [...unique].filter(
        (id) => returned.indexOf(id) !== returned.lastIndexOf(id)
      );
      expect(twice.sort((a, b) => a - b)).toEqual([
        2001, 2002, 2003, 2004, 2005
      ]);
      // The new photos themselves are not part of the forward scan
      expect([9001, 9002, 9003, 9004, 9005].some((id) => unique.has(id))).toBe(
        false
      );
    });
  });

  describe('photos removed from an already fetched page', () => {
    // Remove 5 photos of page 1 (ids 2999..2995) after it was fetched
    const removedIds = [2999, 2998, 2997, 2996, 2995];
    const removeFromPage1 = (): void => {
      for (const id of removedIds) nas.removePhoto(id);
    };
    const stillPresent = makePhotos(TOTAL, { startId: 1 })
      .map((p) => p.id)
      .filter((id) => !removedIds.includes(id));

    regressionTest(
      '[REGRESSION][F19] every photo present during the whole scan is returned',
      async () => {
        const { unique } = await scan(removeFromPage1);
        expect(stillPresent.filter((id) => !unique.has(id))).toEqual([]);
      }
    );

    test('[EVIDENCE][F19] 5 deletions in page 1 -> ids 1996..2000 skipped, 2990 of 2995 remaining photos returned', async () => {
      const { returned, unique } = await scan(removeFromPage1);

      const skipped = stillPresent.filter((id) => !unique.has(id));
      expect(skipped.sort((a, b) => a - b)).toEqual([
        1996, 1997, 1998, 1999, 2000
      ]);
      // 1000 (page 1, before deletion) + 1000 + 995
      expect(returned).toHaveLength(2995);
      expect(stillPresent.filter((id) => unique.has(id))).toHaveLength(2990);
    });
  });
});
