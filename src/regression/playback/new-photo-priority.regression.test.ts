/**
 * @jest-environment node
 *
 * New photo playback modes: random / priority / interleave.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'npp';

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

describe('new photo playback priority', () => {
  test('initial catalog does not mark all photos as newcomers', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'priority'
    });
    engine.startNewCycle(snap([1, 2, 3], 'fp1'));
    expect(engine.getState().newcomerKeys).toEqual([]);
  });

  test('reconcile on empty prior rebuild does not classify newcomers', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'priority'
    });
    engine.reconcile(snap([1, 2, 3], 'fp1'), {
      schemaVersion: 1,
      fingerprint: '',
      cycleId: 1,
      pending: [],
      displayed: [],
      retries: {},
      quarantined: {},
      history: []
    });
    expect(engine.getState().newcomerKeys).toEqual([]);
    expect(engine.getState().pending).toHaveLength(3);
  });

  test('priority: newcomers preferred next; older pending not dropped', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'priority',
      interleaveInterval: 100
    });
    engine.startNewCycle(snap([1, 2, 3], 'fp1'));
    engine.beginDisplay('t1');
    engine.acknowledge('t1');

    engine.reconcile(snap([1, 2, 3, 99], 'fp2'));
    expect(engine.getState().newcomerKeys).toContain(makePhotoKey(NS, 0, 99));
    expect(engine.peekNext()).toBe(makePhotoKey(NS, 0, 99));
    expect(engine.getState().pending).toContain(makePhotoKey(NS, 0, 2));
    expect(engine.getState().cycleId).toBe(1);
  });

  test('interleave: every 5th auto-display picks a newcomer', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'interleave',
      interleaveInterval: 5
    });
    engine.startNewCycle(snap([1, 2, 3, 4, 5, 6], 'fp1'));
    engine.reconcile(snap([1, 2, 3, 4, 5, 6, 99], 'fp2'));
    const newcomer = makePhotoKey(NS, 0, 99);
    expect(engine.getState().newcomerKeys).toContain(newcomer);

    const picked: string[] = [];
    for (let i = 0; i < 5; i++) {
      const token = `t${i}`;
      const key = engine.beginDisplay(token)!;
      picked.push(key);
      engine.acknowledge(token);
    }
    expect(picked[4]).toBe(newcomer);
    expect(picked.slice(0, 4).every((k) => k !== newcomer)).toBe(true);
  });

  test('already displayed keys are not re-queued as newcomers', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'priority'
    });
    engine.startNewCycle(snap([1, 2], 'fp1'));
    engine.beginDisplay('a');
    engine.acknowledge('a');
    engine.reconcile(snap([1, 2], 'fp1'));
    expect(engine.getState().pending).not.toContain(makePhotoKey(NS, 0, 1));
    expect(engine.getState().newcomerKeys ?? []).toHaveLength(0);
  });

  test('newcomerKeys persist across store save/load', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'npp-'));
    try {
      const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
      const engine = new PlaybackEngine({
        deterministicOrder: true,
        newPhotoMode: 'priority'
      });
      engine.startNewCycle(snap([1, 2], 'fp1'));
      engine.reconcile(snap([1, 2, 9], 'fp2'));
      await store.save(engine.getState());
      const loaded = await store.load();
      expect(loaded!.newcomerKeys).toContain(makePhotoKey(NS, 0, 9));
      expect(loaded!.cycleId).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('priority fairness: older pending served after consecutive newcomers', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'priority',
      interleaveInterval: 2
    });
    engine.startNewCycle(snap([1, 2], 'fp1'));
    engine.reconcile(snap([1, 2, 10, 11], 'fp2'));
    const picks: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t = `f${i}`;
      picks.push(engine.beginDisplay(t)!);
      engine.acknowledge(t);
    }
    const oldKeys = new Set([makePhotoKey(NS, 0, 1), makePhotoKey(NS, 0, 2)]);
    // Third pick should be fairness toward older pending after 2 newcomers
    expect(oldKeys.has(picks[2])).toBe(true);
  });
});
