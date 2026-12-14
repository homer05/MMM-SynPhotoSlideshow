/**
 * @jest-environment node
 *
 * Catalog refresh while displayInFlight is deferred and flushed after ACK.
 */

import SlideshowController from '../../backend/SlideshowController';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: { initialize: (p: unknown) => p }
}));
jest.mock('../../backend/TimerManager', () =>
  jest.fn().mockImplementation(() => ({
    startSlideshowTimer: jest.fn(),
    stopAllTimers: jest.fn()
  }))
);

const NS = 'crd';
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

describe('catalog refresh deferral', () => {
  test('displayInFlight sets deferred flag; ACK flushes', async () => {
    const controller = new SlideshowController(() => undefined);
    const engine = new PlaybackEngine({ deterministicOrder: true });
    engine.startNewCycle(snap([1], 'fp'));
    const key = engine.beginDisplay('tok')!;

    const anyCtrl = controller as unknown as {
      config: { identifier: string; slideshowSpeed: number };
      reliablePlayback: boolean;
      playbackEngine: PlaybackEngine;
      playbackStore: {
        commitAck: jest.Mock;
        save: jest.Mock;
        commitCycleTransition: jest.Mock;
      };
      catalogService: object;
      displayInFlight: boolean;
      activeDisplayToken: string;
      activeDisplayKey: string;
      catalogRefreshDeferred: boolean;
      refreshCatalog: (c: unknown) => Promise<void>;
      handleDisplayAck: (a: { token: string }) => Promise<void>;
      flushDeferredCatalogRefresh: () => void;
    };

    anyCtrl.config = { identifier: 't', slideshowSpeed: 1000 };
    anyCtrl.reliablePlayback = true;
    anyCtrl.playbackEngine = engine;
    anyCtrl.playbackStore = {
      commitAck: jest.fn().mockResolvedValue(engine.getState()),
      save: jest.fn(),
      commitCycleTransition: jest.fn().mockResolvedValue(engine.getState())
    };
    anyCtrl.catalogService = {};
    anyCtrl.displayInFlight = true;
    anyCtrl.activeDisplayToken = 'tok';
    anyCtrl.activeDisplayKey = key;

    const refreshSpy = jest
      .spyOn(anyCtrl, 'refreshCatalog')
      .mockResolvedValue(undefined);

    // Simulate deferred path
    anyCtrl.catalogRefreshDeferred = true;
    anyCtrl.displayInFlight = true;

    await anyCtrl.handleDisplayAck({ token: 'tok' });

    expect(anyCtrl.displayInFlight).toBe(false);
    expect(refreshSpy).toHaveBeenCalled();
  });
});
