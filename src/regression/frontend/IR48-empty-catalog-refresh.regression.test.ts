/**
 * @jest-environment node
 *
 * IR48 – a successful empty catalog refresh clears playback; a later
 * non-empty catalog resumes. Failed scans leave the previous list in place.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import SlideshowController from '../../backend/SlideshowController';
import PhotoCatalogService from '../../backend/catalog/PhotoCatalogService';
import CatalogStore from '../../backend/catalog/CatalogStore';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import { makePhotoKey } from '../../backend/playback/photoKey';
import type { PageOutcome } from '../../backend/playback/types';
import type { ModuleConfig } from '../../types';

jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: { initialize: (p: unknown) => p }
}));

const NS = 'ir48';

const photoPage = (ids: number[]): PageOutcome => ({
  kind: 'page',
  rawCount: ids.length,
  items: ids.map((id) => ({
    key: makePhotoKey(NS, 0, id),
    synologyId: id,
    spaceId: 0,
    filename: `${id}.jpg`,
    sources: ['person:1']
  })),
  skipped: 0,
  requestedLimit: 100,
  effectiveLimit: 100,
  rawRecordIds: ids
});

const endPage: PageOutcome = { kind: 'end', rawCount: 0 };

describe('[IR48] successful empty catalog', () => {
  let dir: string;
  const controllers: SlideshowController[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir48-'));
  });

  afterEach(() => {
    for (const controller of controllers) {
      const anyCtrl = controller as unknown as {
        timerManager: {
          stopSlideshowTimer: () => void;
          stopRefreshTimer: () => void;
        };
        ackTimer: NodeJS.Timeout | null;
        catalogRefreshTimer: NodeJS.Timeout | null;
        nasRecoveryTimer: NodeJS.Timeout | null;
      };
      anyCtrl.timerManager.stopSlideshowTimer();
      anyCtrl.timerManager.stopRefreshTimer();
      if (anyCtrl.ackTimer) clearTimeout(anyCtrl.ackTimer);
      if (anyCtrl.catalogRefreshTimer)
        clearInterval(anyCtrl.catalogRefreshTimer);
      if (anyCtrl.nasRecoveryTimer) clearTimeout(anyCtrl.nasRecoveryTimer);
    }
    controllers.length = 0;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const harness = (
    phases: Array<'photos' | 'empty' | 'fail'>
  ): {
    refresh: () => Promise<void>;
    pending: () => number;
    started: () => boolean;
    notifications: string[];
    inFlight: () => boolean;
    ack: () => Promise<void>;
    settle: () => Promise<void>;
  } => {
    const notifications: string[] = [];
    const controller = new SlideshowController((name) => {
      notifications.push(name);
    });
    controllers.push(controller);
    let phaseIndex = 0;
    let callsInPhase = 0;
    const client = {
      listBrowseItemPage: async (
        _source: unknown,
        offset: number
      ): Promise<PageOutcome> => {
        const phase = phases[Math.min(phaseIndex, phases.length - 1)];
        callsInPhase += 1;
        if (phase === 'fail') {
          return { kind: 'error', reason: 'transient', message: 'offline' };
        }
        if (phase === 'empty') return endPage;
        if (offset === 0) return photoPage([11, 12]);
        return endPage;
      }
    };
    const anyCtrl = controller as unknown as {
      reliablePlayback: boolean;
      playbackStarted: boolean;
      playbackEngine: PlaybackEngine;
      playbackStore: PlaybackStateStore;
      catalogService: PhotoCatalogService;
      sourceFingerprint: string;
      config: Partial<ModuleConfig>;
      synologyManager: {
        ensureClient: () => Promise<typeof client>;
        getClient: () => typeof client;
      };
      imageProcessor: { readFile: jest.Mock };
      refreshCatalog: (config: Partial<ModuleConfig>) => Promise<void>;
      displayInFlight: boolean;
      activeDisplayToken: string | null;
      activeDisplayKey: string | null;
      ackTimer: NodeJS.Timeout | null;
    };
    anyCtrl.reliablePlayback = true;
    anyCtrl.sourceFingerprint = 'src-ir48';
    anyCtrl.playbackEngine = new PlaybackEngine({ deterministicOrder: true });
    anyCtrl.playbackStore = new PlaybackStateStore(dir, dir, {
      snapshotEveryAcks: 1
    });
    const catalog = new PhotoCatalogService(new CatalogStore(dir, dir));
    catalog.setSourceFingerprint('src-ir48');
    anyCtrl.catalogService = catalog;
    anyCtrl.synologyManager = {
      ensureClient: async () => client,
      getClient: () => client
    };
    anyCtrl.imageProcessor = {
      readFile: jest.fn((_p, cb: (data: string) => void) => {
        cb('data:image/jpeg;base64,YQ==');
      })
    };
    anyCtrl.config = {
      identifier: 'ir48',
      synologyUrl: 'https://nas.example.test',
      synologyPersonIds: [1],
      randomizeImageOrder: false,
      slideshowSpeed: 60_000,
      playbackAckTimeout: 60_000
    };
    return {
      notifications,
      refresh: async () => {
        callsInPhase = 0;
        await anyCtrl.refreshCatalog(anyCtrl.config);
        if (callsInPhase > 0) phaseIndex += 1;
        if (anyCtrl.ackTimer) clearTimeout(anyCtrl.ackTimer);
      },
      pending: () => anyCtrl.playbackEngine.getState().pending.length,
      started: () => anyCtrl.playbackStarted,
      inFlight: () => anyCtrl.displayInFlight,
      settle: async () => {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      },
      ack: async () => {
        const engine = anyCtrl.playbackEngine.getState();
        await controller.handleDisplayAck({
          token: anyCtrl.activeDisplayToken,
          key: engine.inFlight?.key || anyCtrl.activeDisplayKey
        } as { token: string; key: string });
        if (anyCtrl.ackTimer) clearTimeout(anyCtrl.ackTimer);
      }
    };
  };

  test('[FIXED][IR48] non-empty → empty → non-empty resumes without an empty cycle', async () => {
    const h = harness(['photos', 'empty', 'photos']);
    await h.refresh();
    await h.settle();
    expect(h.started()).toBe(true);
    expect(h.inFlight()).toBe(true);
    await h.ack();
    expect(h.inFlight()).toBe(false);

    const shown = h.pending();
    await h.refresh();
    expect(h.pending()).toBe(0);
    expect(h.inFlight()).toBe(false);
    expect(shown).toBeGreaterThan(0);

    await h.refresh();
    await h.settle();
    expect(
      h.notifications.filter((n) => n === 'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE')
        .length
    ).toBeGreaterThan(1);
    expect(h.inFlight()).toBe(true);
  });

  test('[FIXED][IR48] failed scan does not clear the active list', async () => {
    const h = harness(['photos', 'fail']);
    await h.refresh();
    await h.settle();
    await h.ack();
    const pendingAfterAck = h.pending();
    await h.refresh();
    expect(h.pending()).toBe(pendingAfterAck);
    expect(h.started()).toBe(true);
  });
});
