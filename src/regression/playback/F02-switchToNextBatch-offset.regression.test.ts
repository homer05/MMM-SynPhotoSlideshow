/**
 * @jest-environment node
 *
 * F02 – Batch offset oscillation eliminated: full catalog shuffle bag.
 */
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'testhost0001';

const snapshotOf = (ids: number[]): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: `fp-${ids.length}`,
  scannedAt: Date.now(),
  sourceNs: NS,
  entries: ids.map((id) => ({
    key: makePhotoKey(NS, 0, id),
    synologyId: id,
    spaceId: 0,
    filename: `SYN_${id}.jpg`,
    sources: ['person:1']
  })),
  stats: []
});

describe('[F02] no batch-offset playback (fixed)', () => {
  test('[FIXED][F02] full catalog is shown once without offset resets', () => {
    const engine = new PlaybackEngine({ rng: () => 0.3 });
    engine.startNewCycle(
      snapshotOf(Array.from({ length: 50 }, (_, i) => i + 1))
    );
    const seen: string[] = [];
    while (!engine.isCycleComplete()) {
      const token = `t${seen.length}`;
      const key = engine.beginDisplay(token);
      expect(key).toBeTruthy();
      engine.acknowledge(token);
      seen.push(key!);
    }
    expect(seen).toHaveLength(50);
    expect(new Set(seen).size).toBe(50);
    expect(engine.counters().unexpectedRepeats).toBe(0);
  });
});
