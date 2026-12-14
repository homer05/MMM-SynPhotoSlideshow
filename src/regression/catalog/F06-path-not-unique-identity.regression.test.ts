/**
 * @jest-environment node
 *
 * F06 – PhotoItem.path is not a unique photo identity (client side).
 *
 * processPhotoList() sets `path = photo.filename`. Two different photos with
 * the same filename (e.g. IMG_0001.JPG from two cameras) therefore produce
 * identical `path` values, although their synologyId differs. The runtime
 * uses `path` as key for shown-image tracking and frontend identity.
 *
 * Documented (evidence only): removeDuplicatePhotos() deduplicates by
 * synologyId alone and ignores spaceId, so the same unit id coming from the
 * personal space and the shared (team) space collapses into one item even
 * though the client itself assigns them different ids ('0_7' vs '1_7').
 */

jest.mock('axios');
jest.mock('../../backend/Logger');

import axios from 'axios';
import SynologyManager from '../../backend/SynologyManager';
import { makeConfig } from '../../test-utils/config';
import { regressionTest } from '../../test-utils/regression';
import {
  FakeSynologyNas,
  type FakeRequest
} from '../../test-utils/synology/FakeSynologyNas';
import {
  makePhoto,
  makePhotos,
  newestFirst
} from '../../test-utils/synology/syntheticPhotos';

const PERSON = 101;
const DUPLICATE_NAME = 'IMG_0001.JPG';

describe('[F06] PhotoItem.path is not a unique identity', () => {
  let nas: FakeSynologyNas;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas();
    nas.install(axios.get as jest.Mock);
  });

  describe('identical filenames', () => {
    const config = makeConfig({
      synologyPersonIds: [PERSON],
      synologyMaxPhotos: 100
    });

    beforeEach(() => {
      // 10 photos, ids 1..10; ids 3 and 8 share the same filename
      nas.addPerson(
        PERSON,
        newestFirst(
          makePhotos(10, {
            filename: (id) =>
              id === 3 || id === 8 ? DUPLICATE_NAME : `SYN_${id}.jpg`
          })
        )
      );
    });

    regressionTest(
      '[REGRESSION][F06] distinct photos get distinct PhotoItem.path values',
      async () => {
        const photos = await new SynologyManager().fetchPhotos(
          config,
          0,
          false
        );
        expect(photos).toHaveLength(10);
        expect(new Set(photos.map((p) => p.path)).size).toBe(10);
      }
    );

    test('[EVIDENCE][F06] two photos (ids 3 and 8) share path IMG_0001.JPG; 10 photos -> 9 distinct paths', async () => {
      const photos = await new SynologyManager().fetchPhotos(config, 0, false);

      expect(photos).toHaveLength(10);
      expect(new Set(photos.map((p) => p.synologyId)).size).toBe(10);
      expect(new Set(photos.map((p) => p.path)).size).toBe(9);

      const clash = photos.filter((p) => p.path === DUPLICATE_NAME);
      expect(
        clash
          .map((p) => p.synologyId)
          .sort((a, b) => (a as number) - (b as number))
      ).toEqual([3, 8]);
    });
  });

  describe('dedupe ignores spaceId', () => {
    const TAG_PERSONAL = 5;
    const TAG_SHARED = 9;
    const config = makeConfig({
      synologyTagNames: ['Family'],
      synologyMaxPhotos: 100
    });

    const isApi =
      (api: string, extra: (r: FakeRequest) => boolean = () => true) =>
      (r: FakeRequest): boolean =>
        r.api === api && extra(r);
    const ok = (data: unknown) => () => ({ data: { success: true, data } });

    beforeEach(() => {
      nas
        .addFault({
          name: 'personal tags',
          match: isApi('SYNO.Foto.Browse.GeneralTag'),
          times: Infinity,
          respond: ok({ list: [{ id: TAG_PERSONAL, name: 'Family' }] })
        })
        .addFault({
          name: 'shared tags',
          match: isApi('SYNO.FotoTeam.Browse.GeneralTag'),
          times: Infinity,
          respond: ok({ list: [{ id: TAG_SHARED, name: 'Family' }] })
        })
        .addFault({
          name: 'personal tag items',
          match: isApi(
            'SYNO.Foto.Browse.Item',
            (r) => r.params.general_tag_id === String(TAG_PERSONAL)
          ),
          times: Infinity,
          respond: ok({
            list: [makePhoto(7, { filename: 'PERSONAL_7.jpg' }), makePhoto(1)]
          })
        })
        .addFault({
          name: 'shared tag items',
          match: isApi(
            'SYNO.FotoTeam.Browse.Item',
            (r) => r.params.general_tag_id === String(TAG_SHARED)
          ),
          times: Infinity,
          respond: ok({
            list: [makePhoto(7, { filename: 'SHARED_7.jpg' }), makePhoto(2)]
          })
        });
    });

    test('[EVIDENCE][F06] unit id 7 from personal (0_7) and shared space (1_7): 4 items -> 3, shared copy dropped', async () => {
      const photos = await new SynologyManager().fetchPhotos(config, 0, false);
      const items = photos as ((typeof photos)[number] & { id: string })[];

      expect(
        nas.requests.filter((r) => r.params.general_tag_id !== undefined)
      ).toHaveLength(2);
      expect(items.map((p) => p.id).sort()).toEqual(['0_1', '0_7', '1_2']);
      expect(items.find((p) => p.synologyId === 7)?.path).toBe(
        'PERSONAL_7.jpg'
      );
      expect(items.some((p) => p.path === 'SHARED_7.jpg')).toBe(false);
    });
  });
});
