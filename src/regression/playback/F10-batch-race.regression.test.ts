/**
 * @jest-environment node
 *
 * F10 – Single-flight display.
 */
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ns';

const snap = (): CatalogSnapshot => ({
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
});

describe('[F10] single-flight display (fixed)', () => {
  test('[FIXED][F10] concurrent beginDisplay does not double-consume pending', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap());
    const a = engine.beginDisplay('t1');
    const b = engine.beginDisplay('t2');
    expect(a).toBe(b);
    expect(engine.getState().pending).toHaveLength(3);
    engine.acknowledge('t1');
    expect(engine.getState().pending).toHaveLength(2);
  });
});
