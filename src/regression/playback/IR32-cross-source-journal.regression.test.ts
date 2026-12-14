/**
 * @jest-environment node
 *
 * IR32 – Journal ACKs from source A must not apply when loading source B.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { emptyState } from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir32';

describe('[IR32] cross-source journal replay', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir32-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR32] source-B load ignores source-A ACK journal entries', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const key = makePhotoKey(NS, 0, 1);
    const stateA = {
      ...emptyState('fp-content'),
      sourceFingerprint: 'source-A',
      cycleId: 1,
      pending: [key, makePhotoKey(NS, 0, 2), makePhotoKey(NS, 0, 3)],
      displayed: [] as string[]
    };
    await store.save(stateA);
    stateA.displayed = [key];
    stateA.pending = stateA.pending.filter((k) => k !== key);
    await store.commitAck(stateA, 'tok-a', key);

    // Source B: same photo keys / content fingerprint, different source
    const stateB = {
      ...emptyState('fp-content'),
      sourceFingerprint: 'source-B',
      cycleId: 1,
      pending: [key, makePhotoKey(NS, 0, 2), makePhotoKey(NS, 0, 3)],
      displayed: [] as string[],
      journalWatermark: 0
    };
    await store.save(stateB);

    const loaded = await store.load();
    expect(loaded!.sourceFingerprint).toBe('source-B');
    expect(loaded!.displayed).toHaveLength(0);
    expect(loaded!.pending).toHaveLength(3);
  });
});
