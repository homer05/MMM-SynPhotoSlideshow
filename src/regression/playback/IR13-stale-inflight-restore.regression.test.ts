/**
 * @jest-environment node
 *
 * IR13 – Restored inFlight tokens must be invalidated; photo returns to pending.
 */

import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type {
  CatalogSnapshot,
  PlaybackState
} from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ir13';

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

describe('[IR13] stale in-flight after restore', () => {
  test('[FIXED][IR13] restore clears inFlight and requeues key without ACK', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    const catalog = snap();
    engine.startNewCycle(catalog);
    const key = engine.beginDisplay('old-token');
    expect(key).toBeTruthy();

    const persisted: PlaybackState = {
      ...engine.getState(),
      inFlight: { key: key!, token: 'old-token', startedAt: Date.now() }
    };

    const engine2 = new PlaybackEngine({ rng: () => 0 });
    engine2.restore(catalog, persisted);

    expect(engine2.getState().inFlight).toBeUndefined();
    expect(engine2.getState().pending).toContain(key!);
    expect(engine2.getState().displayed).not.toContain(key!);

    const next = engine2.beginDisplay('new-token');
    expect(next).toBe(key);
    expect(engine2.getState().inFlight?.token).toBe('new-token');
    expect(engine2.acknowledge('old-token')).toBeNull();
  });
});
