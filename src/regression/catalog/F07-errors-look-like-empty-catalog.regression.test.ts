/**
 * @jest-environment node
 *
 * F07 – API errors are indistinguishable from an empty (or smaller) catalog.
 *
 * SynologyManager.fetchPhotos() and SynologyPhotosClient swallow every error
 * (auth failure, transport error, Synology error codes) and resolve with `[]`
 * or with the photos of the albums that happened to succeed. The controller
 * interprets `[]` as "end of catalog" and a short batch as a complete one.
 *
 * Target contract used by the REGRESSION tests: a failed fetch must be
 * observable by the caller – fetchPhotos() rejects instead of resolving with
 * a success-looking (empty or partial) result, so the same offset can be
 * retried.
 */

jest.mock('axios');
jest.mock('../../backend/Logger');

import axios from 'axios';
import SynologyManager from '../../backend/SynologyManager';
import { makeConfig } from '../../test-utils/config';
import { regressionTest } from '../../test-utils/regression';
import {
  apiError,
  FakeSynologyNas,
  listAt,
  networkError,
  SYNOLOGY_ERROR
} from '../../test-utils/synology/FakeSynologyNas';
import {
  makePhotos,
  newestFirst
} from '../../test-utils/synology/syntheticPhotos';

const PERSON_A = 101;
const PERSON_B = 202;

const twoPersons = makeConfig({
  synologyPersonIds: [PERSON_A, PERSON_B],
  synologyMaxPhotos: 3000
});
const onePerson = makeConfig({
  synologyPersonIds: [PERSON_A],
  synologyMaxPhotos: 1000
});

describe('[F07] errors look like an empty catalog', () => {
  let nas: FakeSynologyNas;
  let manager: SynologyManager;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas();
    nas.addPerson(PERSON_A, newestFirst(makePhotos(500, { startId: 1 })));
    nas.addPerson(PERSON_B, newestFirst(makePhotos(500, { startId: 1001 })));
    nas.install(axios.get as jest.Mock);
    manager = new SynologyManager();
  });

  describe('(a) authentication failure', () => {
    beforeEach(() => {
      nas.authShouldFail = true;
    });

    regressionTest(
      '[REGRESSION][F07a] fetchPhotos rejects when login fails',
      async () => {
        await expect(
          manager.fetchPhotos(twoPersons, 0, false)
        ).rejects.toThrow();
      }
    );

    test('[EVIDENCE][F07a] login fails (2 attempts, error 400) -> resolves [] with 0 list requests', async () => {
      await expect(manager.fetchPhotos(twoPersons, 0, false)).resolves.toEqual(
        []
      );
      expect(nas.loginCount).toBe(2);
      expect(nas.listRequests()).toHaveLength(0);
    });
  });

  describe('(b) network error on one person page', () => {
    beforeEach(() => {
      nas.addFault({
        name: 'B offline',
        match: listAt(PERSON_B, 0),
        respond: networkError('ECONNRESET')
      });
    });

    regressionTest(
      '[REGRESSION][F07b] fetchPhotos rejects when one album request fails',
      async () => {
        await expect(
          manager.fetchPhotos(twoPersons, 0, false)
        ).rejects.toThrow();
      }
    );

    test('[EVIDENCE][F07b] person B request throws -> resolves with 500 of 1000 photos, 0 from B', async () => {
      const photos = await manager.fetchPhotos(twoPersons, 0, false);

      expect(nas.listRequests(PERSON_B)).toHaveLength(1);
      expect(photos).toHaveLength(500);
      expect(photos.every((p) => (p.synologyId as number) <= 500)).toBe(true);
    });
  });

  describe('(c) error on a middle page', () => {
    beforeEach(() => {
      nas.addPerson(PERSON_A, newestFirst(makePhotos(3000, { startId: 1 })));
      nas.addFault({
        name: 'page 2 fails',
        match: listAt(PERSON_A, 1000),
        respond: networkError()
      });
    });

    regressionTest(
      '[REGRESSION][F07c] fetchPhotos rejects when the page at offset 1000 fails',
      async () => {
        await expect(
          manager.fetchPhotos(onePerson, 1000, false)
        ).rejects.toThrow();
      }
    );

    test('[EVIDENCE][F07c] failed page 2 returns [] -> runtime loop stops at 1000 of 3000, offset 2000 never requested', async () => {
      const seen = new Set<number>();
      for (let offset = 0; offset < 100_000; offset += 1000) {
        const photos = await manager.fetchPhotos(onePerson, offset, false);
        if (photos.length === 0) break;
        for (const p of photos) seen.add(p.synologyId as number);
      }

      expect(seen.size).toBe(1000);
      expect(nas.listRequests(PERSON_A).map((r) => r.params.offset)).toEqual([
        '0',
        '1000'
      ]);
    });
  });

  describe('(d) session expiry', () => {
    test('[EVIDENCE][F07d] expiry between pages is masked by per-call re-login (2 pages complete, 4 logins)', async () => {
      nas.addPerson(PERSON_A, newestFirst(makePhotos(2000, { startId: 1 })));

      const page1 = await manager.fetchPhotos(onePerson, 0, false);
      nas.expireAllSessions();
      const page2 = await manager.fetchPhotos(onePerson, 1000, false);

      expect(page1).toHaveLength(1000);
      expect(page2).toHaveLength(1000);
      expect(nas.loginCount).toBe(4);
    });

    describe('expiry during a scan (error 119 on person B)', () => {
      beforeEach(() => {
        nas.addFault({
          name: 'session expires before B is listed',
          match: listAt(PERSON_B, 0),
          respond: () => {
            nas.expireAllSessions();
            return apiError(SYNOLOGY_ERROR.SID_NOT_FOUND)();
          }
        });
      });

      regressionTest(
        '[REGRESSION][F07d] fetchPhotos rejects (or re-authenticates) instead of dropping B',
        async () => {
          let photos: unknown[] | null = null;
          let rejected = false;
          try {
            photos = await manager.fetchPhotos(twoPersons, 0, false);
          } catch {
            rejected = true;
          }
          expect(rejected || photos?.length === 1000).toBe(true);
        }
      );

      test('[EVIDENCE][F07d] error 119 for B -> resolves with 500 of 1000 photos, no re-login', async () => {
        const photos = await manager.fetchPhotos(twoPersons, 0, false);

        expect(photos).toHaveLength(500);
        expect(nas.loginCount).toBe(2);
      });
    });
  });

  describe('(e) every item request fails', () => {
    beforeEach(() => {
      nas.addFault({
        name: 'all lists fail',
        match: (r) => r.api === 'SYNO.Foto.Browse.Item',
        times: Infinity,
        respond: networkError()
      });
    });

    regressionTest(
      '[REGRESSION][F07e] fetchPhotos rejects when all item requests fail',
      async () => {
        await expect(
          manager.fetchPhotos(twoPersons, 0, false)
        ).rejects.toThrow();
      }
    );

    test('[EVIDENCE][F07e] 2 of 2 list requests throw -> resolves [] like an empty catalog', async () => {
      await expect(manager.fetchPhotos(twoPersons, 0, false)).resolves.toEqual(
        []
      );
      expect(nas.listRequests()).toHaveLength(2);
    });
  });
});
