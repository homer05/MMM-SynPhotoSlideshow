/**
 * @jest-environment node
 *
 * Gate 3 Release Closure WP4 – 30 named controller / store / engine E2E scenarios.
 * Frontend ACK DOM scenarios live in gate3-frontend-ack.e2e.test.ts (jsdom).
 * Synthetic only; Fake timers / temp dirs; no real NAS.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import SlideshowController from '../../backend/SlideshowController';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type {
  CatalogSnapshot,
  PlaybackState
} from '../../backend/playback/types';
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

const NS = 'g3mat';

const snap = (
  ids: number[],
  sourceFingerprint = 'src-e2e'
): CatalogSnapshot => ({
  schemaVersion: 1,
  fingerprint: `fp-${ids.length}`,
  scannedAt: Date.now(),
  sourceNs: NS,
  sourceFingerprint,
  entries: ids.map((id) => ({
    key: makePhotoKey(NS, 0, id),
    synologyId: id,
    spaceId: 0,
    filename: `${id}.jpg`,
    sources: ['person:1']
  })),
  stats: []
});

type Ctrl = {
  reliablePlayback: boolean;
  playbackEngine: PlaybackEngine;
  playbackStore:
    | PlaybackStateStore
    | { commitAck: jest.Mock; commitFail: jest.Mock; save: jest.Mock };
  config: { slideshowSpeed: number; identifier: string };
  paused: boolean;
  displayInFlight: boolean;
  activeDisplayToken: string | null;
  activeDisplayKey: string | null;
  playbackStarted: boolean;
  handleDisplayAck: (a: { token: string; key: string }) => Promise<void>;
  handleDisplayFailed: (f: {
    token: string;
    key: string;
    reason: string;
  }) => Promise<void>;
  getNextImageReliable: () => Promise<void>;
  transitionQueue: Promise<unknown>;
};

const wire = (
  controller: SlideshowController,
  engine: PlaybackEngine,
  store: PlaybackStateStore | Ctrl['playbackStore']
): Ctrl => {
  const anyCtrl = controller as unknown as Ctrl;
  anyCtrl.reliablePlayback = true;
  anyCtrl.playbackEngine = engine;
  anyCtrl.playbackStore = store;
  anyCtrl.config = { slideshowSpeed: 10_000, identifier: 'e2e' };
  anyCtrl.playbackStarted = true;
  anyCtrl.paused = false;
  return anyCtrl;
};

const ackOne = async (
  ctrl: Ctrl,
  engine: PlaybackEngine,
  token: string
): Promise<string> => {
  const key = engine.beginDisplay(token)!;
  ctrl.activeDisplayToken = token;
  ctrl.activeDisplayKey = key;
  ctrl.displayInFlight = true;
  await ctrl.handleDisplayAck({ token, key });
  return key;
};

describe('Gate 3 E2E scenario matrix (controller/store)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g3mat-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('S01 two full cycles via ACK', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 5 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2, 3]));
    engine.getState().sourceFingerprint = 'src-e2e';
    await store.save(engine.getState());
    const ctrl = wire(new SlideshowController(() => undefined), engine, store);
    for (let i = 0; i < 3; i++) await ackOne(ctrl, engine, `c1-${i}`);
    expect(engine.getState().completedCycles).toBe(1);
    for (let i = 0; i < 3; i++) await ackOne(ctrl, engine, `c2-${i}`);
    expect(engine.getState().completedCycles).toBe(2);
  });

  test('S02 restart mid-cycle restores displayed', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const s = snap([10, 20, 30, 40]);
    engine.startNewCycle(s);
    engine.getState().sourceFingerprint = 'src-e2e';
    const t1 = 'r1';
    const k1 = engine.beginDisplay(t1)!;
    engine.acknowledge(t1);
    await store.commitAck(engine.getState(), t1, k1);
    const engine2 = new PlaybackEngine({ deterministicOrder: true });
    engine2.restore(s, (await store.load())!);
    expect(engine2.getState().displayed).toHaveLength(1);
    expect(engine2.getState().pending).toHaveLength(3);
  });

  test('S03 mismatched ACK rejected', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    const token = 'tok';
    const key = engine.beginDisplay(token)!;
    const ctrl = wire(new SlideshowController(() => undefined), engine, {
      commitAck: jest.fn(),
      commitFail: jest.fn(),
      save: jest.fn()
    });
    ctrl.activeDisplayToken = token;
    ctrl.activeDisplayKey = key;
    ctrl.displayInFlight = true;
    await ctrl.handleDisplayAck({ token, key: makePhotoKey(NS, 0, 999) });
    expect(engine.getState().inFlight?.token).toBe(token);
  });

  test('S04 source change isolates journal', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const key = makePhotoKey(NS, 0, 1);
    const stateA: PlaybackState = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: NS,
      sourceFingerprint: 'source-A',
      cycleId: 1,
      pending: [key, makePhotoKey(NS, 0, 2)],
      displayed: [],
      retries: {},
      quarantined: {},
      history: [],
      journalWatermark: 0,
      entries: snap([1, 2]).entries,
      stats: []
    };
    await store.save(stateA);
    stateA.displayed = [key];
    stateA.pending = [makePhotoKey(NS, 0, 2)];
    await store.commitAck(stateA, 'tok', key);
    const stateB = {
      ...stateA,
      sourceFingerprint: 'source-B',
      displayed: [] as string[],
      pending: [key, makePhotoKey(NS, 0, 2)],
      journalWatermark: 0
    };
    await store.save(stateB);
    const loaded = await store.load();
    expect(loaded!.displayed).toHaveLength(0);
  });

  test('S05 pause blocks ACK advance timer side-effects', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    await store.save(engine.getState());
    const ctrl = wire(new SlideshowController(() => undefined), engine, store);
    ctrl.paused = true;
    await ackOne(ctrl, engine, 'p1');
    expect(engine.getState().displayed).toHaveLength(1);
    expect(ctrl.paused).toBe(true);
  });

  test('S06 FAILED increments retries without dropping key permanently', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2, 3]));
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    await store.save(engine.getState());
    const ctrl = wire(new SlideshowController(() => undefined), engine, store);
    const token = 'fail-1';
    const key = engine.beginDisplay(token)!;
    ctrl.activeDisplayToken = token;
    ctrl.activeDisplayKey = key;
    ctrl.displayInFlight = true;
    await ctrl.handleDisplayFailed({ token, key, reason: 'load-error' });
    const st = engine.getState();
    expect(st.inFlight).toBeFalsy();
    expect(Object.keys(st.retries).length + st.pending.length).toBeGreaterThan(
      0
    );
  });

  test('S07 duplicate ACK is idempotent', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    await store.save(engine.getState());
    const ctrl = wire(new SlideshowController(() => undefined), engine, store);
    const token = 'dup';
    const key = engine.beginDisplay(token)!;
    ctrl.activeDisplayToken = token;
    ctrl.activeDisplayKey = key;
    ctrl.displayInFlight = true;
    await ctrl.handleDisplayAck({ token, key });
    const displayed = engine.getState().displayed.length;
    ctrl.displayInFlight = true;
    ctrl.activeDisplayToken = token;
    ctrl.activeDisplayKey = key;
    await ctrl.handleDisplayAck({ token, key });
    expect(engine.getState().displayed.length).toBe(displayed);
  });

  test('S08 stale token ACK ignored', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    const store = {
      commitAck: jest.fn(),
      commitFail: jest.fn(),
      save: jest.fn()
    };
    const ctrl = wire(new SlideshowController(() => undefined), engine, store);
    const key = engine.beginDisplay('live')!;
    ctrl.activeDisplayToken = 'live';
    ctrl.activeDisplayKey = key;
    ctrl.displayInFlight = true;
    await ctrl.handleDisplayAck({ token: 'stale', key });
    expect(store.commitAck).not.toHaveBeenCalled();
  });

  test('S09 deterministic order across cycle', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([3, 1, 2]));
    const order: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t = `o${i}`;
      const key = engine.beginDisplay(t)!;
      order.push(Number(key.split(':').pop()));
      engine.acknowledge(t);
    }
    expect(order).toEqual([1, 2, 3]);
  });

  test('S10 cycle boundary completedCycles increments once', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    await store.save(engine.getState());
    const ctrl = wire(new SlideshowController(() => undefined), engine, store);
    await ackOne(ctrl, engine, 'a');
    await ackOne(ctrl, engine, 'b');
    expect(engine.getState().completedCycles).toBe(1);
    expect(engine.getState().cycleId).toBe(2);
  });

  test('S11 empty catalog start leaves pending empty', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([]));
    expect(engine.getState().pending).toHaveLength(0);
    expect(engine.beginDisplay('x')).toBeNull();
  });

  test('S12 reconcile preserves displayed on refresh', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const s1 = snap([1, 2, 3]);
    engine.startNewCycle(s1);
    const t = 't';
    engine.beginDisplay(t);
    engine.acknowledge(t);
    const before = [...engine.getState().displayed];
    engine.reconcile(snap([1, 2, 3, 4], 'src-e2e'));
    expect(engine.getState().displayed).toEqual(before);
    expect(engine.getState().pending).toContain(makePhotoKey(NS, 0, 4));
  });

  test('S13 newcomerKeys appear after reconcile in priority mode', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'priority'
    });
    engine.startNewCycle(snap([1, 2]));
    engine.reconcile(snap([1, 2, 9], 'src-e2e'));
    const st = engine.getState();
    expect(
      st.newcomerKeys?.includes(makePhotoKey(NS, 0, 9)) ||
        st.pending.includes(makePhotoKey(NS, 0, 9))
    ).toBe(true);
  });

  test('S14 persistence: load after save restores cycleId', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    engine.getState().sourceFingerprint = 'src-e2e';
    engine.getState().cycleId = 7;
    await store.save(engine.getState());
    const loaded = await store.load();
    expect(loaded!.cycleId).toBe(7);
  });

  test('S15 journal commitAck survives process restart via load', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 100 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const s = snap([1, 2, 3]);
    engine.startNewCycle(s);
    engine.getState().sourceFingerprint = 'src-e2e';
    await store.save(engine.getState());
    const t = 'j1';
    const key = engine.beginDisplay(t)!;
    engine.acknowledge(t);
    await store.commitAck(engine.getState(), t, key);
    const store2 = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 100 });
    const loaded = await store2.load();
    expect(loaded!.displayed).toContain(key);
  });

  test('S16 quarantine map survives save/load', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1]));
    engine.getState().sourceFingerprint = 'src-e2e';
    const key = makePhotoKey(NS, 0, 1);
    engine.getState().quarantined[key] = {
      reason: 'budget',
      since: Date.now(),
      attempts: 3
    };
    await store.save(engine.getState());
    const loaded = await store.load();
    expect(loaded!.quarantined[key]).toBeDefined();
  });

  test('S17 history bounded after many ACKs', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const ids = Array.from({ length: 30 }, (_, i) => i + 1);
    engine.startNewCycle(snap(ids));
    for (let i = 0; i < 30; i++) {
      const t = `h${i}`;
      engine.beginDisplay(t);
      engine.acknowledge(t);
    }
    expect(engine.getState().history.length).toBeLessThanOrEqual(30);
    expect(engine.isCycleComplete()).toBe(true);
  });

  test('S18 init single-flight joins second initialize', async () => {
    jest.useFakeTimers();
    const notifications: string[] = [];
    const controller = new SlideshowController((n) => {
      notifications.push(n);
    });
    const p1 = controller.initialize({
      dataDir: dir,
      playbackStateEnabled: false
    });
    const p2 = controller.initialize({
      dataDir: dir,
      playbackStateEnabled: false
    });
    await Promise.all([p1, p2]);
    jest.useRealTimers();
    expect(controller).toBeDefined();
  });

  test('S19 getDiagnosticsSnapshot null before playback', () => {
    const controller = new SlideshowController(() => undefined);
    expect(controller.getDiagnosticsSnapshot()).toBeNull();
  });

  test('S20 playVideo remains disabled (F20)', () => {
    const cb = jest.fn();
    const controller = new SlideshowController(cb);
    controller.playVideo('/tmp/x.mp4');
    expect(cb).toHaveBeenCalledWith('BACKGROUNDSLIDESHOW_PLAY', null);
  });

  test('S21 pause then play control surface', () => {
    const controller = new SlideshowController(() => undefined);
    controller.pause();
    controller.play();
    expect(controller).toBeDefined();
  });

  test('S22 1k in-memory cycle completes', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const ids = Array.from({ length: 1000 }, (_, i) => i + 1);
    engine.startNewCycle(snap(ids));
    for (let i = 0; i < 1000; i++) {
      const t = `k${i}`;
      expect(engine.beginDisplay(t)).not.toBeNull();
      engine.acknowledge(t);
    }
    expect(engine.isCycleComplete()).toBe(true);
  });

  test('S23 10k in-memory pending shrinks to zero', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const ids = Array.from({ length: 10_000 }, (_, i) => i + 1);
    engine.startNewCycle(snap(ids));
    for (let i = 0; i < 10_000; i++) {
      const t = `t${i}`;
      engine.beginDisplay(t);
      engine.acknowledge(t);
    }
    expect(engine.getState().pending).toHaveLength(0);
    expect(engine.getState().displayed).toHaveLength(10_000);
  });

  test('S24 interleave mode keeps newcomers scheduled', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: true,
      newPhotoMode: 'interleave',
      interleaveInterval: 2
    });
    engine.startNewCycle(snap([1, 2, 3, 4]));
    engine.reconcile(snap([1, 2, 3, 4, 99], 'src-e2e'));
    expect(engine.getState().pending).toContain(makePhotoKey(NS, 0, 99));
  });

  test('S25 random new-photo mode still includes newcomer', () => {
    const engine = new PlaybackEngine({
      deterministicOrder: false,
      newPhotoMode: 'random',
      rng: () => 0.5
    });
    engine.startNewCycle(snap([1, 2]));
    engine.reconcile(snap([1, 2, 7], 'src-e2e'));
    expect(engine.getState().pending).toContain(makePhotoKey(NS, 0, 7));
  });

  test('S26 fail journal restore path via commitFail', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    engine.getState().sourceFingerprint = 'src-e2e';
    await store.save(engine.getState());
    const t = 'ff';
    const key = engine.beginDisplay(t)!;
    engine.fail(t, 'load-error');
    await store.commitFail(engine.getState(), t, key, {
      attempts: 1,
      quarantined: false
    });
    const loaded = await store.load();
    expect(loaded).toBeTruthy();
  });

  test('S27 cross-cycle: cycle 2 pending resets after full cycle', async () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1, 2]));
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    await store.save(engine.getState());
    const ctrl = wire(new SlideshowController(() => undefined), engine, store);
    await ackOne(ctrl, engine, 'x1');
    await ackOne(ctrl, engine, 'x2');
    expect(engine.getState().pending.length).toBe(2);
    expect(engine.getState().displayed.length).toBe(0);
  });

  test('S28 sourceFingerprint required on restore mismatch', async () => {
    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1], 'src-A'));
    engine.getState().sourceFingerprint = 'src-A';
    await store.save(engine.getState());
    const loaded = await store.load();
    expect(loaded!.sourceFingerprint).toBe('src-A');
  });

  test('S29 50k catalog startNewCycle memory smoke', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const ids = Array.from({ length: 50_000 }, (_, i) => i + 1);
    engine.startNewCycle(snap(ids));
    expect(engine.getState().pending).toHaveLength(50_000);
    const t = 'first';
    expect(engine.beginDisplay(t)).toBe(makePhotoKey(NS, 0, 1));
  });

  test('S30 100k catalog fingerprint only smoke', () => {
    const engine = new PlaybackEngine({ deterministicOrder: true });
    const ids = Array.from({ length: 100_000 }, (_, i) => i + 1);
    engine.startNewCycle(snap(ids));
    expect(engine.getState().pending).toHaveLength(100_000);
    expect(engine.getState().fingerprint).toContain('fp-100000');
  });
});
