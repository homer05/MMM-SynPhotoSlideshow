/**
 * @jest-environment node
 *
 * IR10 – 10k photo cycle simulation (Windows dev measurements; not Pi).
 */

import PlaybackEngine from './PlaybackEngine';
import type { CatalogSnapshot } from './types';
import { makePhotoKey } from './photoKey';

const NS = 'perf';

describe('IR10 10k simulation (Windows)', () => {
  test('completes 10_000 photo cycle with 100% coverage', () => {
    const n = 10_000;
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'perf10k',
      scannedAt: Date.now(),
      sourceNs: NS,
      entries: Array.from({ length: n }, (_, i) => ({
        key: makePhotoKey(NS, 0, i + 1),
        synologyId: i + 1,
        spaceId: 0,
        filename: `p${i}.jpg`,
        sources: ['p']
      })),
      stats: []
    };

    const t0 = Date.now();
    const engine = new PlaybackEngine({ rng: () => 0.314159 });
    engine.startNewCycle(snap);
    const seen = new Set<string>();
    while (!engine.isCycleComplete()) {
      const token = `t${seen.size}`;
      const key = engine.beginDisplay(token)!;
      seen.add(key);
      engine.acknowledge(token);
    }
    const ms = Date.now() - t0;
    const mem = process.memoryUsage();

    expect(seen.size).toBe(n);
    expect(engine.counters().playbackCoverage).toBe(1);
    expect(engine.counters().unexpectedRepeats).toBe(0);

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        platform: 'windows-dev',
        photos: n,
        cycleMs: ms,
        heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
        note: 'Not a Raspberry Pi measurement'
      })
    );
  });
});
