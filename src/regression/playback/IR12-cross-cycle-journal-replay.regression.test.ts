/**
 * @jest-environment node
 *
 * IR12 – Journal ACKs from cycle N must not mark photos displayed in cycle N+1.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir12';

const snap3 = (): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: 'fp-ir12',
  scannedAt: 1,
  sourceNs: NS,
  entries: [1, 2, 3].map((id) => ({
    key: makePhotoKey(NS, 0, id),
    synologyId: id,
    spaceId: 0,
    filename: `${id}.jpg`,
    sources: ['p']
  })),
  stats: []
});

describe('[IR12] cross-cycle journal replay', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir12-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR12] cycle-2 load does not re-apply cycle-1 ACKs', async () => {
    const store = new PlaybackStateStore(dir, dir);
    const engine = new PlaybackEngine({ rng: () => 0 });
    const snap = snap3();
    engine.startNewCycle(snap);

    while (!engine.isCycleComplete()) {
      const token = `c1-${engine.getState().displayed.length}`;
      const key = engine.beginDisplay(token)!;
      const state = engine.acknowledge(token)!;
      await store.commitAck(state, token, key);
    }

    expect(engine.getState().displayed).toHaveLength(3);
    engine.startNextCycle();
    await store.commitCycleTransition(engine.getState());

    const loaded = await store.load();
    expect(loaded).toBeTruthy();
    expect(loaded!.cycleId).toBe(2);
    expect(loaded!.displayed).toHaveLength(0);
    expect(loaded!.pending).toHaveLength(3);
  });
});
