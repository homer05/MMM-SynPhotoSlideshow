/**
 * @jest-environment node
 *
 * IR18 – unexpectedRepeats is measured, not hard-coded to 0.
 */

import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ir18';

describe('[IR18] unexpected repeat counters', () => {
  test('[FIXED][IR18] injected duplicate display increments unexpectedRepeats', () => {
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
    const first = engine.beginDisplay('t0')!;
    engine.acknowledge('t0');
    expect(engine.counters().unexpectedRepeats).toBe(0);

    // Inject a second display of the same key in the same cycle
    engine.setState({
      ...engine.getState(),
      inFlight: { key: first, token: 'dup', startedAt: Date.now() }
    });
    engine.acknowledge('dup');
    expect(engine.counters().unexpectedRepeats).toBe(1);
    expect(engine.getState().displayed.filter((k) => k === first)).toHaveLength(
      1
    );
  });
});
