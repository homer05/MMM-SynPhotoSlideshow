/**
 * @jest-environment node
 *
 * IR40 – persistence failure after ACK must not schedule further advances.
 */

import SlideshowController from '../../backend/SlideshowController';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import { makePhotoKey } from '../../backend/playback/photoKey';
import type { CatalogSnapshot } from '../../backend/playback/types';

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

describe('[IR40] persistence failure serialization', () => {
  test('[FIXED][IR40] ACK persistence failure sets persistenceBlocked', async () => {
    const controller = new SlideshowController(() => undefined);
    const engine = new PlaybackEngine({ rng: () => 0 });
    const key = makePhotoKey('ns', 0, 1);
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: 'ns',
      entries: [
        {
          key,
          synologyId: 1,
          spaceId: 0,
          filename: '1.jpg',
          sources: ['p']
        }
      ],
      stats: []
    };
    engine.startNewCycle(snap);
    engine.beginDisplay('tok-1');

    const anyCtrl = controller as unknown as {
      reliablePlayback: boolean;
      playbackEngine: PlaybackEngine;
      playbackStore: { commitAck: jest.Mock; save: jest.Mock };
      activeDisplayToken: string;
      activeDisplayKey: string;
      displayInFlight: boolean;
      persistenceBlocked: boolean;
      timerManager: { startSlideshowTimer: jest.Mock };
      handleDisplayAck: (ack: { token: string }) => Promise<void>;
    };
    anyCtrl.reliablePlayback = true;
    anyCtrl.playbackEngine = engine;
    anyCtrl.playbackStore = {
      commitAck: jest.fn().mockRejectedValue(new Error('disk full')),
      save: jest.fn()
    };
    anyCtrl.activeDisplayToken = 'tok-1';
    anyCtrl.activeDisplayKey = key;
    anyCtrl.displayInFlight = true;

    await anyCtrl.handleDisplayAck({ token: 'tok-1' });

    expect(anyCtrl.persistenceBlocked).toBe(true);
    expect(anyCtrl.displayInFlight).toBe(true);
    expect(anyCtrl.timerManager.startSlideshowTimer).not.toHaveBeenCalled();
  });
});
