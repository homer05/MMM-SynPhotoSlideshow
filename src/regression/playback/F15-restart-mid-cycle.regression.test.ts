/**
 * @jest-environment node
 *
 * F15 – Restart mid-cycle restores displayed/pending from state + journal.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ns';

describe('[F15] restart mid-cycle (fixed)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f15-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][F15] restore continues without losing displayed progress', async () => {
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: NS,
      entries: [1, 2, 3, 4, 5].map((id) => ({
        key: makePhotoKey(NS, 0, id),
        synologyId: id,
        spaceId: 0,
        filename: `${id}.jpg`,
        sources: ['p']
      })),
      stats: []
    };
    const store = new PlaybackStateStore(dir, dir);
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap);
    engine.beginDisplay('t0');
    const state = engine.acknowledge('t0')!;
    await store.commitAck(state, 't0', state.lastDisplayed!);

    const engine2 = new PlaybackEngine({ rng: () => 0 });
    const loaded = await store.load();
    expect(loaded).toBeTruthy();
    engine2.restore(snap, loaded!);
    expect(engine2.getState().displayed).toHaveLength(1);
    expect(engine2.getState().pending).toHaveLength(4);
    expect(engine2.counters().playbackCoverage).toBe(0.2);
  });
});
