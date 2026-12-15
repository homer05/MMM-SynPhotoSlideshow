/**
 * @jest-environment node
 *
 * F03 – Cycle must not reset until pending is empty.
 */
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'testhost0001';

const snapshotOf = (n: number): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: `fp-${n}`,
  scannedAt: Date.now(),
  sourceNs: NS,
  entries: Array.from({ length: n }, (_, i) => ({
    key: makePhotoKey(NS, 0, i + 1),
    synologyId: i + 1,
    spaceId: 0,
    filename: `SYN_${i + 1}.jpg`,
    sources: ['person:1']
  })),
  stats: []
});

describe('[F03] premature cycle reset (fixed)', () => {
  test('[FIXED][F03] startNextCycle only after cycle complete', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snapshotOf(5));
    engine.beginDisplay('t0');
    engine.acknowledge('t0');
    expect(engine.isCycleComplete()).toBe(false);
    expect(engine.getState().cycleId).toBe(1);
    while (!engine.isCycleComplete()) {
      const t = `t${engine.getState().displayed.length}`;
      engine.beginDisplay(t);
      engine.acknowledge(t);
    }
    engine.startNextCycle();
    expect(engine.getState().cycleId).toBe(2);
    expect(engine.getState().displayed).toHaveLength(0);
    expect(engine.getState().pending).toHaveLength(5);
  });
});
