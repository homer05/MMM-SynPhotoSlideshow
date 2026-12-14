/**
 * @jest-environment node
 *
 * IR27 – Last photo of cycle N must not be first of cycle N+1 when ≥2 photos.
 */

import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ir27';

describe('[IR27] cycle boundary shuffle', () => {
  test('[FIXED][IR27] next cycle does not start with previous last when n>=2', () => {
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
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
    };
    // RNG that would otherwise put last key first after reshuffle
    let i = 0;
    const seq = [0, 0, 0, 0, 0, 0, 0, 0];
    const engine = new PlaybackEngine({
      rng: () => seq[i++ % seq.length] ?? 0
    });
    engine.startNewCycle(snap);
    let last: string | null = null;
    while (!engine.isCycleComplete()) {
      const t = `t${engine.getState().displayed.length}`;
      last = engine.beginDisplay(t);
      engine.acknowledge(t);
    }
    engine.startNextCycle();
    expect(engine.peekNext()).not.toBe(last);
  });
});
