/**
 * @jest-environment node
 *
 * IR41 – randomizeImageOrder=false must survive refresh and cycle transition.
 */

import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ir41';

const snap = (ids: number[], fp: string): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: fp,
  scannedAt: 1,
  sourceNs: NS,
  entries: ids.map((id) => ({
    key: makePhotoKey(NS, 0, id),
    synologyId: id,
    spaceId: 0,
    filename: `${id}.jpg`,
    sources: ['p']
  })),
  stats: []
});

describe('[IR41] deterministic order persistence', () => {
  test('[FIXED][IR41] cycle transition and reconcile keep ascending synologyId', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([3, 1, 2], 'fp1'));
    expect(
      engine
        .getState()
        .pending.map((k) => engine.getCatalogEntry(k)!.synologyId)
    ).toEqual([1, 2, 3]);

    engine.beginDisplay('t1');
    engine.acknowledge('t1');
    engine.beginDisplay('t2');
    engine.acknowledge('t2');
    engine.beginDisplay('t3');
    engine.acknowledge('t3');
    expect(engine.isCycleComplete()).toBe(true);

    engine.startNextCycle();
    expect(
      engine
        .getState()
        .pending.map((k) => engine.getCatalogEntry(k)!.synologyId)
    ).toEqual([1, 2, 3]);

    engine.reconcile(snap([3, 1, 2, 4], 'fp2'));
    const pendingIds = engine
      .getState()
      .pending.map((k) => engine.getCatalogEntry(k)!.synologyId);
    expect(pendingIds).toContain(4);
    // Newcomers append in order; remaining pending stays ordered relative to adds
    expect(pendingIds[pendingIds.length - 1]).toBe(4);
  });
});
