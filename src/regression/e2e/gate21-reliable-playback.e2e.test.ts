/**
 * @jest-environment node
 *
 * Gate 2.1 end-to-end chain (synthetic only):
 * Fake pages → PhotoCatalogService → PlaybackEngine → PlaybackStateStore
 * covering IR12/13/16/18/19 and multi-cycle restart scenarios.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type {
  CatalogEntry,
  CatalogSnapshot
} from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'e2e';
const person = (id: number): CatalogSource => ({
  kind: 'person',
  id,
  paramName: 'person_id'
});

const entry = (id: number, source: string): CatalogEntry => ({
  key: makePhotoKey(NS, 0, id),
  synologyId: id,
  spaceId: 0,
  filename: `SYN_${id}.jpg`,
  sources: [source]
});

const albumFetcher =
  (albums: Record<number, number[]>): PageFetcher =>
  async (source, offset, limit) => {
    const ids = albums[source.id] ?? [];
    const slice = ids.slice(offset, offset + limit);
    if (slice.length === 0) return { kind: 'end', rawCount: 0 };
    return {
      kind: 'page',
      rawCount: slice.length,
      items: slice.map((id) => entry(id, `person_id:${source.id}`)),
      skipped: 0,
      requestedLimit: limit,
      effectiveLimit: limit,
      rawRecordIds: slice
    };
  };

describe('Gate 2.1 E2E reliable playback', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('8000 unique photos across overlapping persons + two full cycles + mid restart', async () => {
    const a = Array.from({ length: 4000 }, (_, i) => i + 1);
    const b = Array.from({ length: 4000 }, (_, i) => i + 10001);
    // 200 overlap
    for (let i = 0; i < 200; i++) b[i] = i + 1;

    const catalog = new PhotoCatalogService({
      load: async () => null,
      save: async () => undefined,
      filePath: ''
    } as never);

    const scan = await catalog.scan(
      NS,
      [person(1), person(2)],
      albumFetcher({ 1: a, 2: b }),
      { pageSize: 500 }
    );
    expect(scan.status).toBe('complete');
    expect(scan.entries.length).toBe(7800);

    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: scan.fingerprint,
      scannedAt: scan.scannedAt,
      sourceNs: NS,
      entries: scan.entries,
      stats: scan.stats
    };

    const store = new PlaybackStateStore(dir, dir, {
      snapshotEveryAcks: 100,
      keepStateBackup: false
    });
    const engine = new PlaybackEngine({ rng: () => 0.37 });
    engine.startNewCycle(snap);
    await store.save(engine.getState());

    // Mid-cycle restart after 50 ACKs
    for (let i = 0; i < 50; i++) {
      const token = `c1-${i}`;
      const key = engine.beginDisplay(token)!;
      const state = engine.acknowledge(token)!;
      await store.commitAck(state, token, key);
    }

    const mid = await store.load();
    const engine2 = new PlaybackEngine({ rng: () => 0.37 });
    engine2.restore(snap, mid!);
    expect(engine2.getState().displayed.length).toBeGreaterThanOrEqual(50);
    expect(engine2.getState().inFlight).toBeUndefined();

    while (!engine2.isCycleComplete()) {
      const token = `c1b-${engine2.getState().displayed.length}`;
      const key = engine2.beginDisplay(token)!;
      const state = engine2.acknowledge(token)!;
      await store.commitAck(state, token, key);
    }
    expect(engine2.counters().playbackCoverage).toBe(1);
    expect(engine2.counters().unexpectedRepeats).toBe(0);

    engine2.startNextCycle();
    await store.commitCycleTransition(engine2.getState());

    const afterCycle = await store.load();
    expect(afterCycle!.cycleId).toBe(2);
    expect(afterCycle!.displayed).toHaveLength(0);
    expect(afterCycle!.pending.length).toBe(snap.entries.length);

    // Stale cycle-1 ACK in journal must not fill cycle 2
    const engine3 = new PlaybackEngine({ rng: () => 0.1 });
    engine3.restore(snap, afterCycle!);
    expect(engine3.getState().displayed).toHaveLength(0);
  }, 120_000);

  test('10k cycle with real journal persistence measures write load', async () => {
    const n = 10_000;
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'e2e10k',
      scannedAt: Date.now(),
      sourceNs: NS,
      entries: Array.from({ length: n }, (_, i) => entry(i + 1, 'p')),
      stats: []
    };
    const store = new PlaybackStateStore(dir, dir, {
      snapshotEveryAcks: 250,
      keepStateBackup: false
    });
    const engine = new PlaybackEngine({ rng: () => 0.42 });
    engine.startNewCycle(snap);
    await store.save(engine.getState());

    while (!engine.isCycleComplete()) {
      const token = `t${engine.getState().displayed.length}`;
      const key = engine.beginDisplay(token)!;
      const state = engine.acknowledge(token)!;
      await store.commitAck(state, token, key);
    }

    const journalBytes = fs.statSync(store.journalPath).size;
    const stateBytes = fs.statSync(store.statePath).size;
    expect(engine.counters().playbackCoverage).toBe(1);
    expect(journalBytes).toBeGreaterThan(1000);
    // State file should be much smaller than n * full rewrite each time
    expect(stateBytes).toBeLessThan(n * 200);
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        photos: n,
        journalBytes,
        stateBytes,
        platform: 'windows-dev-persist'
      })
    );
  }, 180_000);
});
