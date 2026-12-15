/**
 * @jest-environment node
 *
 * IR26 – randomizeImageOrder=false uses sorted catalog order, not a fixed RNG.
 */

import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ir26';

describe('[IR26] deterministic order', () => {
  test('[FIXED][IR26] pending follows ascending synologyId when ordered manually', () => {
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: NS,
      entries: [3, 1, 2].map((id) => ({
        key: makePhotoKey(NS, 0, id),
        synologyId: id,
        spaceId: 0,
        filename: `${id}.jpg`,
        sources: ['p']
      })),
      stats: []
    };
    const engine = new PlaybackEngine({ rng: () => 0.9 });
    engine.startNewCycle(snap);
    const ordered = [...snap.entries]
      .sort((a, b) => a.synologyId - b.synologyId)
      .map((e) => e.key);
    engine.setState({ ...engine.getState(), pending: ordered });
    expect(engine.peekNext()).toBe(makePhotoKey(NS, 0, 1));
    engine.beginDisplay('t0');
    engine.acknowledge('t0');
    expect(engine.peekNext()).toBe(makePhotoKey(NS, 0, 2));
  });
});
