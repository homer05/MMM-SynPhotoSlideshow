/**
 * @jest-environment node
 */

import PlaybackEngine, { shuffleKeys } from './PlaybackEngine';
import type { CatalogSnapshot } from './types';
import { makePhotoKey } from './photoKey';

const NS = 'testhost0001';

const snapshotOf = (ids: number[]): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: `fp-${ids.length}`,
  scannedAt: Date.now(),
  sourceNs: NS,
  entries: ids.map((id) => ({
    key: makePhotoKey(NS, 0, id),
    synologyId: id,
    spaceId: 0,
    filename: `SYN_${id}.jpg`,
    sources: ['person:1']
  })),
  stats: []
});

describe('PlaybackEngine', () => {
  test('shuffle is deterministic with a fixed RNG', () => {
    let i = 0;
    const seq = [0.9, 0.1, 0.5, 0.2, 0.8];
    const rng = () => seq[i++ % seq.length];
    expect(shuffleKeys(['a', 'b', 'c', 'd'], rng)).toEqual(
      shuffleKeys(['a', 'b', 'c', 'd'], () => /* reset */ 0) &&
        shuffleKeys(
          ['a', 'b', 'c', 'd'],
          (() => {
            let j = 0;
            return () => seq[j++ % seq.length];
          })()
        )
    );
  });

  test('full cycle shows every photo exactly once (no unexpected repeats)', () => {
    const engine = new PlaybackEngine({ rng: () => 0.5 });
    const snap = snapshotOf([1, 2, 3, 4, 5]);
    engine.startNewCycle(snap);

    const seen: string[] = [];
    for (let n = 0; n < 5; n++) {
      const token = `t${n}`;
      const key = engine.beginDisplay(token);
      expect(key).toBeTruthy();
      engine.acknowledge(token);
      seen.push(key!);
    }

    expect(new Set(seen).size).toBe(5);
    expect(engine.isCycleComplete()).toBe(true);
    expect(engine.counters().playbackCoverage).toBe(1);
    expect(engine.counters().successfullyDisplayed).toBe(5);
    expect(engine.counters().quarantined).toBe(0);
  });

  test('failed displays are not counted as shown; quarantine after max retries', () => {
    const engine = new PlaybackEngine({ rng: () => 0, maxRetries: 2 });
    engine.startNewCycle(snapshotOf([1]));

    engine.beginDisplay('a');
    engine.fail('a', 'load');
    expect(engine.counters().successfullyDisplayed).toBe(0);
    expect(engine.getState().pending).toHaveLength(1);

    engine.beginDisplay('b');
    engine.fail('b', 'load');
    expect(engine.counters().quarantined).toBe(1);
    expect(engine.counters().successfullyDisplayed).toBe(0);
    expect(engine.isCycleComplete()).toBe(true);
    expect(engine.counters().playbackCoverage).toBe(0);
    expect(engine.counters().processingProgress).toBe(1);
  });

  test('stale ACK is ignored', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snapshotOf([1, 2]));
    engine.beginDisplay('live');
    expect(engine.acknowledge('stale')).toBeNull();
    expect(engine.getState().inFlight?.token).toBe('live');
  });

  test('reconcile adds newcomers without dropping pending', () => {
    const engine = new PlaybackEngine({ rng: () => 0 });
    engine.startNewCycle(snapshotOf([1, 2]));
    const first = engine.beginDisplay('t0');
    expect(first).toBeTruthy();
    engine.acknowledge('t0');

    const next = snapshotOf([1, 2, 3]);
    next.fingerprint = 'fp-new';
    engine.reconcile(next);

    expect(engine.getState().displayed).toContain(first!);
    expect(engine.getState().pending).toContain(makePhotoKey(NS, 0, 3));
    expect(engine.getState().pending).not.toContain(first!);
  });

  test('next cycle reshuffles and clears quarantine', () => {
    const engine = new PlaybackEngine({ rng: () => 0, maxRetries: 1 });
    engine.startNewCycle(snapshotOf([1, 2]));
    engine.beginDisplay('a');
    engine.fail('a', 'x');
    engine.beginDisplay('b');
    engine.acknowledge('b');
    expect(engine.isCycleComplete()).toBe(true);

    engine.startNextCycle();
    expect(engine.getState().cycleId).toBe(2);
    expect(engine.getState().displayed).toHaveLength(0);
    expect(engine.getState().pending).toHaveLength(2);
    expect(Object.keys(engine.getState().quarantined)).toHaveLength(0);
  });
});
