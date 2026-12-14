/**
 * @jest-environment node
 *
 * Gate 3 controller E2E harness – real SlideshowController + PlaybackEngine +
 * PlaybackStateStore with mocked Synology/cache boundaries only.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import SlideshowController from '../../backend/SlideshowController';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: {
    initialize: (p: Record<string, unknown>) => ({
      identifier: 'e2e',
      synologyUrl: 'https://nas.example.test',
      synologyAccount: 'alice',
      synologyPassword: 'x',
      synologyPersonIds: [1],
      synologyConceptIds: [],
      synologyGeocodingIds: [],
      synologyAlbumName: '',
      synologyTagNames: [],
      synologyShareToken: '',
      synologyMaxPhotos: 500,
      enableImageCache: false,
      enableMemoryMonitor: false,
      playbackStateEnabled: true,
      playbackDiagnosticsEnabled: false,
      randomizeImageOrder: false,
      slideshowSpeed: 10_000,
      dataDir: p.dataDir,
      ...p
    })
  }
}));

const NS = 'g3e2e';

const smallSnap = (ids: number[]): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: `fp-${ids.join('-')}`,
  scannedAt: Date.now(),
  sourceNs: NS,
  sourceFingerprint: 'src-e2e',
  entries: ids.map((id) => ({
    key: makePhotoKey(NS, 0, id),
    synologyId: id,
    spaceId: 0,
    filename: `${id}.jpg`,
    sources: ['person:1']
  })),
  stats: []
});

describe('Gate 3 controller E2E', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g3e2e-'));
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('two full cycles via ACK with real engine+store', async () => {
    const notifications: Array<{ n: string; p: unknown }> = [];
    const controller = new SlideshowController((n, p) => {
      notifications.push({ n, p });
    });

    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 5 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const snap = smallSnap([1, 2, 3]);
    engine.startNewCycle(snap);
    engine.getState().sourceFingerprint = 'src-e2e';
    await store.save(engine.getState());

    const anyCtrl = controller as unknown as {
      reliablePlayback: boolean;
      playbackEngine: PlaybackEngine;
      playbackStore: PlaybackStateStore;
      config: { slideshowSpeed: number; identifier: string };
      paused: boolean;
      displayInFlight: boolean;
      activeDisplayToken: string | null;
      activeDisplayKey: string | null;
      playbackStarted: boolean;
      handleDisplayAck: (a: { token: string; key: string }) => Promise<void>;
      getNextImageReliable: () => Promise<void>;
    };
    anyCtrl.reliablePlayback = true;
    anyCtrl.playbackEngine = engine;
    anyCtrl.playbackStore = store;
    anyCtrl.config = { slideshowSpeed: 10_000, identifier: 'e2e' };
    anyCtrl.playbackStarted = true;

    // Drive cycle 1 without ImageProcessor (inject beginDisplay + ACK)
    for (let i = 0; i < 3; i++) {
      const token = `c1-${i}`;
      const key = engine.beginDisplay(token)!;
      anyCtrl.activeDisplayToken = token;
      anyCtrl.activeDisplayKey = key;
      anyCtrl.displayInFlight = true;
      await anyCtrl.handleDisplayAck({ token, key });
    }
    expect(engine.getState().cycleId).toBe(2);
    expect(engine.getState().completedCycles).toBe(1);

    for (let i = 0; i < 3; i++) {
      const token = `c2-${i}`;
      const key = engine.beginDisplay(token)!;
      anyCtrl.activeDisplayToken = token;
      anyCtrl.activeDisplayKey = key;
      anyCtrl.displayInFlight = true;
      await anyCtrl.handleDisplayAck({ token, key });
    }
    expect(engine.getState().cycleId).toBe(3);
    expect(engine.getState().completedCycles).toBe(2);

    const loaded = await store.load();
    expect(loaded!.completedCycles).toBeGreaterThanOrEqual(1);
  });

  test('restart mid-cycle restores displayed without loss', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const snap = smallSnap([10, 20, 30, 40]);
    engine.startNewCycle(snap);
    engine.getState().sourceFingerprint = 'src-e2e';

    const t1 = 'r1';
    const k1 = engine.beginDisplay(t1)!;
    engine.acknowledge(t1);
    await store.commitAck(engine.getState(), t1, k1);

    const t2 = 'r2';
    const k2 = engine.beginDisplay(t2)!;
    engine.acknowledge(t2);
    await store.commitAck(engine.getState(), t2, k2);

    const engine2 = new PlaybackEngine({ deterministicOrder: true });
    const prior = await store.load();
    engine2.restore(snap, prior!);
    expect(engine2.getState().displayed).toHaveLength(2);
    expect(engine2.getState().pending).toHaveLength(2);
  });

  test('mismatched ACK is rejected with no side effects', async () => {
    const controller = new SlideshowController(() => undefined);
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const snap = smallSnap([1, 2]);
    engine.startNewCycle(snap);
    const token = 'tok';
    const key = engine.beginDisplay(token)!;

    const anyCtrl = controller as unknown as {
      reliablePlayback: boolean;
      playbackEngine: PlaybackEngine;
      playbackStore: { commitAck: jest.Mock };
      activeDisplayToken: string;
      activeDisplayKey: string;
      displayInFlight: boolean;
      handleDisplayAck: (a: { token: string; key: string }) => Promise<void>;
    };
    anyCtrl.reliablePlayback = true;
    anyCtrl.playbackEngine = engine;
    anyCtrl.playbackStore = { commitAck: jest.fn() };
    anyCtrl.activeDisplayToken = token;
    anyCtrl.activeDisplayKey = key;
    anyCtrl.displayInFlight = true;

    await anyCtrl.handleDisplayAck({
      token,
      key: makePhotoKey(NS, 0, 999)
    });
    expect(engine.getState().inFlight?.token).toBe(token);
    expect(anyCtrl.playbackStore.commitAck).not.toHaveBeenCalled();
  });

  test('source change does not replay foreign journal ACKs', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const key = makePhotoKey(NS, 0, 1);
    const stateA = {
      ...smallSnap([1, 2, 3]),
      schemaVersion: 1 as const,
      fingerprint: 'fp',
      sourceFingerprint: 'source-A',
      cycleId: 1,
      pending: [key, makePhotoKey(NS, 0, 2), makePhotoKey(NS, 0, 3)],
      displayed: [] as string[],
      retries: {},
      quarantined: {},
      history: [] as string[],
      journalWatermark: 0
    };
    await store.save(stateA);
    stateA.displayed = [key];
    stateA.pending = stateA.pending.filter((k) => k !== key);
    await store.commitAck(stateA, 'tok', key);

    const stateB = {
      ...stateA,
      sourceFingerprint: 'source-B',
      displayed: [] as string[],
      pending: [key, makePhotoKey(NS, 0, 2), makePhotoKey(NS, 0, 3)],
      journalWatermark: 0
    };
    await store.save(stateB);
    const loaded = await store.load();
    expect(loaded!.displayed).toHaveLength(0);
    expect(loaded!.pending).toHaveLength(3);
  });
});
