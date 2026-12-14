/**
 * @jest-environment node
 *
 * F13 – Session lifecycle and secret handling (client side).
 *
 * (a) Every SynologyManager.fetchPhotos() call creates a new client and logs
 *     in twice (FileStation + PhotoStation) without ever logging out, so
 *     sessions accumulate on the NAS.
 * (b) PhotoItem.url embeds `_sid=<session>`; the session id is persisted in
 *     catalog items (and later forwarded with them).
 * (c) Once the session expires, an already built thumbnail URL answers with
 *     JSON error bytes (HTTP 200) and downloadPhoto() returns them as if
 *     they were image data.
 * (d) Login is a GET request with `passwd` in the query string.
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
const config = makeConfig({
  synologyPersonIds: [PERSON],
  synologyMaxPhotos: 100
});

describe('[F13] session lifecycle', () => {
  let nas: FakeSynologyNas;
  let manager: SynologyManager;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas();
    nas.addPerson(PERSON, newestFirst(makePhotos(300, { startId: 1 })));
    nas.install(axios.get as jest.Mock);
    manager = new SynologyManager();
  });

  const fetchThreePages = async (): Promise<void> => {
    for (const offset of [0, 100, 200]) {
      await manager.fetchPhotos(config, offset, false);
    }
  };

  describe('(a) session leak', () => {
    regressionTest(
      '[REGRESSION][F13a] 3 fetchPhotos calls leave at most 2 active sessions',
      async () => {
        await fetchThreePages();
        expect(nas.activeSessionCount).toBeLessThanOrEqual(2);
      }
    );

    test('[EVIDENCE][F13a] 3 fetchPhotos calls -> 6 logins, 6 active sessions, 0 logouts', async () => {
      await fetchThreePages();

      expect(nas.loginCount).toBe(6);
      expect(nas.activeSessionCount).toBe(6);
      expect(nas.loggedOutSessions).toHaveLength(0);
    });
  });

  describe('(b) session id in catalog items', () => {
    regressionTest(
      '[REGRESSION][F13b] PhotoItem.url does not contain a session id',
      async () => {
        const photos = await manager.fetchPhotos(config, 0, false);
        expect(photos.length).toBeGreaterThan(0);
        expect(photos.filter((p) => /_sid=/u.test(p.url ?? ''))).toHaveLength(
          0
        );
      }
    );

    test('[EVIDENCE][F13b] all 100 PhotoItem.url values contain _sid=synthetic-sid-1', async () => {
      const photos = await manager.fetchPhotos(config, 0, false);

      expect(photos).toHaveLength(100);
      expect(
        photos.every((p) => (p.url ?? '').includes('_sid=synthetic-sid-1'))
      ).toBe(true);
    });
  });

  describe('(c) stale thumbnail URL', () => {
    const downloadAfterExpiry = async (): Promise<Buffer | null> => {
      const [photo] = await manager.fetchPhotos(config, 0, false);
      nas.expireAllSessions();
      const client = manager.getClient();
      if (!client || !photo.url)
        throw new Error('setup: client or url missing');
      try {
        return await client.downloadPhoto(photo.url);
      } catch {
        return null;
      }
    };

    regressionTest(
      '[REGRESSION][F13c] downloadPhoto does not return a JSON error body as image',
      async () => {
        const result = await downloadAfterExpiry();
        expect(result).toBeNull();
      }
    );

    test('[EVIDENCE][F13c] after expiry downloadPhoto returns the JSON error {code:119} as Buffer', async () => {
      const result = await downloadAfterExpiry();

      expect(Buffer.isBuffer(result)).toBe(true);
      const text = String(result);
      expect(JSON.parse(text)).toEqual({
        success: false,
        error: { code: 119 }
      });
      // Small JSON body treated as image data (real images are >> 100 bytes)
      expect(result!.length).toBeLessThan(100);
    });
  });

  describe('(d) password in query string', () => {
    const loginRequests = () =>
      nas.requests.filter(
        (r) => r.api === 'SYNO.API.Auth' && r.method === 'login'
      );

    regressionTest(
      '[REGRESSION][F13d] no GET request carries the password in its query',
      async () => {
        await manager.fetchPhotos(config, 0, false);
        expect(
          nas.requests.filter((r) => r.params.passwd !== undefined)
        ).toHaveLength(0);
      }
    );

    test('[EVIDENCE][F13d] both logins are GET requests with passwd=synthetic-password in params', async () => {
      await manager.fetchPhotos(config, 0, false);

      expect(loginRequests()).toHaveLength(2);
      expect(loginRequests().map((r) => r.params.passwd)).toEqual([
        'synthetic-password',
        'synthetic-password'
      ]);
      expect(
        (axios.post as jest.Mock | undefined)?.mock?.calls.length ?? 0
      ).toBe(0);
    });
  });
});
