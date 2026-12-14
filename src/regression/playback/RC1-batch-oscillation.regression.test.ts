/**
 * @jest-environment node
 *
 * RC1 = F02+F03 – 100% coverage, zero unexpected repeats.
 */
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ns';

describe('[RC1] batch oscillation (fixed)', () => {
  test('[FIXED][RC1] 100% playback coverage with zero unexpected repeats', () => {
    const n = 200;
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: NS,
      entries: Array.from({ length: n }, (_, i) => ({
        key: makePhotoKey(NS, 0, i + 1),
        synologyId: i + 1,
        spaceId: 0,
        filename: `${i}.jpg`,
        sources: ['p']
      })),
      stats: []
    };
    const engine = new PlaybackEngine({ rng: () => 0.42 });
    engine.startNewCycle(snap);
    const seen = new Set<string>();
    while (!engine.isCycleComplete()) {
      const token = `t${seen.size}`;
      const key = engine.beginDisplay(token)!;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      engine.acknowledge(token);
    }
    expect(seen.size).toBe(n);
    expect(engine.counters().playbackCoverage).toBe(1);
    expect(engine.counters().unexpectedRepeats).toBe(0);
  });
});
