/**
 * @jest-environment node
 *
 * F13 – Session reuse via SynologyManager.ensureClient; FILELIST without URLs.
 * Fixed in Gate 2. Historical evidence of per-fetch login: git history.
 */

jest.mock('axios');
jest.mock('../../backend/Logger');

import axios from 'axios';
import SynologyManager from '../../backend/SynologyManager';
import { makeConfig } from '../../test-utils/config';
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

describe('[F13] session lifecycle (fixed)', () => {
  let nas: FakeSynologyNas;
  let manager: SynologyManager;

  beforeEach(() => {
    jest.clearAllMocks();
    nas = new FakeSynologyNas();
    nas.addPerson(PERSON, newestFirst(makePhotos(50, { startId: 1 })));
    nas.install(axios.get as jest.Mock);
    manager = new SynologyManager();
  });

  test('[FIXED][F13a] ensureClient reuses the same client across calls', async () => {
    const a = await manager.ensureClient(config);
    const b = await manager.ensureClient(config);
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    expect(nas.loginCount).toBeLessThanOrEqual(2);
  });

  test('[FIXED][F13b] repeated fetchPhotos does not create a new client each time', async () => {
    await manager.fetchPhotos(config, 0, false);
    const first = manager.getClient();
    await manager.fetchPhotos(config, 0, false);
    expect(manager.getClient()).toBe(first);
  });
});
