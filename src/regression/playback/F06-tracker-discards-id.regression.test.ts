/**
 * @jest-environment node
 *
 * F06 – Progress keyed by PhotoKey, not filename.
 */
import { makePhotoKey } from '../../backend/playback/photoKey';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';

const NS = 'ns';

describe('[F06-playback] tracker identity (fixed)', () => {
  test('[FIXED][F06] displayed set stores PhotoKeys not paths', () => {
    const k1 = makePhotoKey(NS, 0, 1);
    const k2 = makePhotoKey(NS, 0, 2);
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: NS,
      entries: [
        {
          key: k1,
          synologyId: 1,
          spaceId: 0,
          filename: 'same.jpg',
          sources: ['p']
        },
        {
          key: k2,
          synologyId: 2,
          spaceId: 0,
          filename: 'same.jpg',
          sources: ['p']
        }
      ],
      stats: []
    };
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap);
    engine.beginDisplay('t0');
    engine.acknowledge('t0');
    expect(engine.getState().displayed[0]).toMatch(/:\d+:\d+$/u);
  });
});
