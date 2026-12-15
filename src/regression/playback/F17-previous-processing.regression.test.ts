/**
 * @jest-environment node
 *
 * F17 – PREVIOUS uses history without consuming the bag twice.
 */
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ns';

describe('[F17] PREVIOUS processing (fixed)', () => {
  test('[FIXED][F17] previousKey does not shrink pending', () => {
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
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap);
    engine.beginDisplay('t0');
    engine.acknowledge('t0');
    engine.beginDisplay('t1');
    engine.acknowledge('t1');
    const pendingBefore = engine.getState().pending.length;
    const prev = engine.previousKey();
    expect(prev).toBeTruthy();
    expect(engine.getState().pending).toHaveLength(pendingBefore);
    expect(engine.getState().displayed).toHaveLength(2);
  });
});
