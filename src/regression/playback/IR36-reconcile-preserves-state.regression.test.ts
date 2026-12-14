/**
 * @jest-environment node
 *
 * IR36 – reconcile must preserve sourceFingerprint, journalWatermark, completedCycles.
 */

import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

const NS = 'ir36';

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

describe('[IR36] reconcile preserves persistent fields', () => {
  test('[FIXED][IR36] refresh keeps fingerprint metadata and diagnostics', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snap([1, 2], 'fp-old'));
    engine.setState({
      ...engine.getState(),
      sourceFingerprint: 'source-A',
      journalWatermark: 17,
      completedCycles: 4,
      unexpectedRepeats: 2,
      failedDisplays: 3,
      manualReshows: 1
    });
    engine.beginDisplay('t0');
    engine.acknowledge('t0');

    engine.reconcile(snap([1, 2, 3], 'fp-new'));
    const state = engine.getState();
    expect(state.sourceFingerprint).toBe('source-A');
    expect(state.journalWatermark).toBe(17);
    expect(state.completedCycles).toBe(4);
    expect(state.unexpectedRepeats).toBe(2);
    expect(state.failedDisplays).toBe(3);
    expect(state.manualReshows).toBe(1);
    expect(state.cycleId).toBe(1);
    expect(state.displayed.length).toBe(1);
    expect(state.pending).toContain(makePhotoKey(NS, 0, 3));
  });
});
