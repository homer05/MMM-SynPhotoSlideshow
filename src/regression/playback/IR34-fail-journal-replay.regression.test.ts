/**
 * @jest-environment node
 *
 * IR34 – Failure journal entries must restore retry counters after restart.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { emptyState } from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

describe('[IR34] fail journal replay', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir34-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR34] retry counter restored from fail journal after load', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 100 });
    const key = makePhotoKey('ns', 0, 1);
    const state = {
      ...emptyState('fp'),
      sourceFingerprint: 'src',
      cycleId: 1,
      pending: [key],
      displayed: [] as string[],
      retries: { [key]: 1 },
      journalWatermark: 0
    };
    await store.save(state);
    // Snapshot has retries wiped (crash before snapshot) – only journal has fail
    const wiped = { ...state, retries: {} };
    await store.save(wiped);
    await store.commitFail(wiped, 'tok', key, {
      attempts: 1,
      reason: 'download-failed'
    });

    const loaded = await store.load();
    expect(loaded!.retries[key]).toBe(1);
  });
});
