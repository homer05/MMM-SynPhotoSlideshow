/**
 * @jest-environment node
 *
 * IR49 – concurrent NEXT during a slow cycle-transition persist must not
 * open a second in-flight display. Uses the real SlideshowController path.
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
  default: { initialize: (p: unknown) => p }
}));

const NS = 'ir49';

describe('[IR49] cycle transition single-flight', () => {
  let dir: string;
  const controllers: SlideshowController[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir49-'));
  });

  afterEach(() => {
    for (const controller of controllers) {
      const anyCtrl = controller as unknown as {
        timerManager: {
          stopSlideshowTimer: () => void;
          stopRefreshTimer: () => void;
        };
        ackTimer: NodeJS.Timeout | null;
      };
      anyCtrl.timerManager.stopSlideshowTimer();
      anyCtrl.timerManager.stopRefreshTimer();
      if (anyCtrl.ackTimer) clearTimeout(anyCtrl.ackTimer);
    }
    controllers.length = 0;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR49] delayed commitCycleTransition rejects a concurrent NEXT', async () => {
    const notifications: string[] = [];
    const controller = new SlideshowController((name) => {
      notifications.push(name);
    });
    controllers.push(controller);
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp-2',
      scannedAt: 1,
      sourceNs: NS,
      entries: [1, 2].map((id) => ({
        key: makePhotoKey(NS, 0, id),
        synologyId: id,
        spaceId: 0,
        filename: `${id}.jpg`,
        sources: ['person:1']
      })),
      stats: []
    };
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap);
    const first = engine.beginDisplay('seed')!;
    engine.acknowledge('seed');
    const second = engine.beginDisplay('seed-2')!;
    engine.acknowledge('seed-2');
    expect(engine.isCycleComplete()).toBe(true);
    expect(first).not.toBe(second);

    const store = new PlaybackStateStore(dir, dir, { snapshotEveryAcks: 1 });
    await store.save(engine.getState());
    const original = store.commitCycleTransition.bind(store);
    let commits = 0;
    store.commitCycleTransition = async (state) => {
      commits += 1;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 40);
      });
      return original(state);
    };

    const anyCtrl = controller as unknown as {
      reliablePlayback: boolean;
      playbackEngine: PlaybackEngine;
      playbackStore: PlaybackStateStore;
      config: {
        identifier: string;
        slideshowSpeed: number;
        playbackAckTimeout: number;
        synologyUrl: string;
      };
      paused: boolean;
      imageProcessor: { readFile: jest.Mock };
      synologyManager: { getClient: () => null };
      displayInFlight: boolean;
      activeDisplayToken: string | null;
      ackTimer: NodeJS.Timeout | null;
    };
    anyCtrl.reliablePlayback = true;
    anyCtrl.playbackEngine = engine;
    anyCtrl.playbackStore = store;
    anyCtrl.paused = false;
    anyCtrl.config = {
      identifier: 'ir49',
      slideshowSpeed: 60_000,
      playbackAckTimeout: 60_000,
      synologyUrl: 'https://nas.example.test'
    };
    anyCtrl.synologyManager = { getClient: () => null };
    anyCtrl.imageProcessor = {
      readFile: jest.fn((_p, cb: (data: string) => void) => {
        cb('data:image/jpeg;base64,YQ==');
      })
    };

    await Promise.all([controller.getNextImage(), controller.getNextImage()]);
    if (anyCtrl.ackTimer) clearTimeout(anyCtrl.ackTimer);

    expect(commits).toBe(1);
    expect(engine.getState().cycleId).toBe(2);
    expect(engine.getState().inFlight).toBeDefined();
    expect(anyCtrl.displayInFlight).toBe(true);
    expect(anyCtrl.activeDisplayToken).toBeTruthy();
    expect(
      notifications.filter((n) => n === 'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE')
    ).toHaveLength(1);
  });
});
