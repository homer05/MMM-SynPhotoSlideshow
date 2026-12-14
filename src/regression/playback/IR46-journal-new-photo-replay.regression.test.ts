/**
 * @jest-environment node
 *
 * IR46 – journal replay restores new-photo counters and history when ACKs
 * were persisted without a fresh full snapshot.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir46';
const keyOf = (id: number): string => makePhotoKey(NS, 0, id);

const catalog = (ids: number[]): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: `fp-${ids.join('-')}`,
  scannedAt: 1,
  sourceNs: NS,
  sourceFingerprint: 'src-ir46',
  entries: ids.map((id) => ({
    key: keyOf(id),
    synologyId: id,
    spaceId: 0,
    filename: `${id}.jpg`,
    sources: ['person:1']
  })),
  stats: []
});

describe('[IR46] journal recovery of new-photo priority', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir46-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR46] replay restores interleave position, history and newcomerKeys', async () => {
    const ids = [1, 2, 3, 4, 5, 6, 7];
    const snap = catalog(ids);
    const newcomer = keyOf(7);
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'interleave',
      interleaveInterval: 5
    });
    engine.startNewCycle(snap);
    const seeded = engine.getState();
    seeded.sourceFingerprint = 'src-ir46';
    seeded.newcomerKeys = [newcomer];
    engine.setState(seeded);

    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 100 });
    await store.save(engine.getState());

    for (let i = 0; i < 4; i++) {
      const token = `ack-${i}`;
      const shown = engine.beginDisplay(token);
      expect(shown).toBe(keyOf(i + 1));
      expect(engine.acknowledge(token)).not.toBeNull();
      await store.commitAck(engine.getState(), token, shown!);
    }

    const snapshotOnDisk = JSON.parse(
      fs.readFileSync(path.join(dir, 'playback-state.json'), 'utf8')
    ) as { autoDisplayCount?: number; displayed: string[] };
    expect(snapshotOnDisk.displayed).toHaveLength(0);
    expect(snapshotOnDisk.autoDisplayCount ?? 0).toBe(0);

    const loaded = await new PlaybackStateStore(dir, dir, {
      snapshotEveryAcks: 100
    }).load();
    expect(loaded).not.toBeNull();
    expect(loaded!.autoDisplayCount).toBe(4);
    expect(loaded!.history).toEqual([keyOf(1), keyOf(2), keyOf(3), keyOf(4)]);
    expect(loaded!.newcomerKeys).toEqual([newcomer]);
    expect(loaded!.displayed).toEqual([keyOf(1), keyOf(2), keyOf(3), keyOf(4)]);

    const resumed = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'interleave',
      interleaveInterval: 5
    });
    resumed.restore(snap, loaded!);
    expect(resumed.beginDisplay('next')).toBe(newcomer);

    const again = await new PlaybackStateStore(dir, dir, {
      snapshotEveryAcks: 100
    }).load();
    expect(again!.autoDisplayCount).toBe(4);
    expect(again!.history).toHaveLength(4);
  });
});
