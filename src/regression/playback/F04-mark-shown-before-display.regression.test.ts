/**
 * @jest-environment node
 *
 * F04/F18 – Mark displayed only after ACK.
 */
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'testhost0001';

const snap = (): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: 'fp',
  scannedAt: Date.now(),
  sourceNs: NS,
  entries: [
    {
      key: makePhotoKey(NS, 0, 1),
      synologyId: 1,
      spaceId: 0,
      filename: 'a.jpg',
      sources: ['person:1']
    }
  ],
  stats: []
});

describe('[F04] mark shown before display (fixed)', () => {
  test('[FIXED][F04] beginDisplay does not count as successfully displayed', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap());
    engine.beginDisplay('tok');
    expect(engine.counters().successfullyDisplayed).toBe(0);
    expect(engine.counters().inFlight).toBe(1);
    engine.acknowledge('tok');
    expect(engine.counters().successfullyDisplayed).toBe(1);
  });

  test('[FIXED][F18] failed display never increments successfullyDisplayed', () => {
    const engine = new PlaybackEngine({ rng: () => 0, maxRetries: 3 });
    engine.startNewCycle(snap());
    engine.beginDisplay('a');
    engine.fail('a', 'timeout');
    expect(engine.counters().successfullyDisplayed).toBe(0);
  });
});
