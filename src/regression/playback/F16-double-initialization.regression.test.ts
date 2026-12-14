/**
 * @jest-environment node
 *
 * F16 – Double beginDisplay / in-flight guard (engine-level single flight).
 * Controller also guards reliablePlayback init; covered here at engine layer.
 */
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ns';

describe('[F16] double initialization (fixed)', () => {
  test('[FIXED][F16] second beginDisplay while in flight is a no-op consume', () => {
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: NS,
      entries: [1, 2].map((id) => ({
        key: makePhotoKey(NS, 0, id),
        synologyId: id,
        spaceId: 0,
        filename: `${id}.jpg`,
        sources: ['p']
      })),
      stats: []
    };
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap);
    const first = engine.beginDisplay('a');
    const second = engine.beginDisplay('b');
    expect(second).toBe(first);
    expect(engine.getState().inFlight?.token).toBe('a');
  });
});
