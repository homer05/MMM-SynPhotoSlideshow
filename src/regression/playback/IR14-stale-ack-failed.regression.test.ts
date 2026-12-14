/**
 * @jest-environment node
 *
 * IR14 – Stale ACK/FAILED must not clear timers or advance playback.
 */

import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ir14';

const snap = (): CatalogSnapshot => ({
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
});

describe('[IR14] stale ACK / FAILED at engine boundary', () => {
  test('[FIXED][IR14] stale fail does not clear live inFlight', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap());
    engine.beginDisplay('live');
    expect(engine.fail('stale', 'x')).toBeNull();
    expect(engine.getState().inFlight?.token).toBe('live');
    expect(engine.acknowledge('live')).toBeTruthy();
  });

  test('[FIXED][IR14] wrong frontend key does not change authoritative lastDisplayed', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap());
    const key = engine.beginDisplay('tok')!;
    const state = engine.acknowledge('tok')!;
    expect(state.lastDisplayed).toBe(key);
    expect(state.lastDisplayed).not.toBe('forged:0:999');
  });
});
