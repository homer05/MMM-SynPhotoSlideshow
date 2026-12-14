/**
 * @jest-environment node
 *
 * IR39 – ACK/FAILED with valid token but wrong key must be rejected with no side effects.
 */

import SlideshowController from '../../backend/SlideshowController';
import PlaybackEngine, {
  emptyState
} from '../../backend/playback/PlaybackEngine';
import { makePhotoKey } from '../../backend/playback/photoKey';
import type { CatalogSnapshot } from '../../backend/playback/types';

jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: {
    initialize: (p: unknown) => p
  }
}));

describe('[IR39] strict ACK identity', () => {
  test('[FIXED][IR39] mismatched ACK key does not advance displayed', async () => {
    const notifications: Array<{ n: string; p: unknown }> = [];
    const controller = new SlideshowController((n, p) => {
      notifications.push({ n, p });
    });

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

    // Inject engine state into controller via private fields
    const anyCtrl = controller as unknown as {
      reliablePlayback: boolean;
      playbackEngine: PlaybackEngine;
      playbackStore: {
        commitAck: jest.Mock;
        save: jest.Mock;
        commitFail: jest.Mock;
      };
      activeDisplayToken: string;
      activeDisplayKey: string;
      displayInFlight: boolean;
      handleDisplayAck: (ack: { token: string; key: string }) => Promise<void>;
      handleDisplayFailed: (f: {
        token: string;
        key: string;
        reason?: string;
      }) => Promise<void>;
    };
    anyCtrl.reliablePlayback = true;
    anyCtrl.playbackEngine = engine;
    anyCtrl.playbackStore = {
      commitAck: jest.fn(),
      save: jest.fn(),
      commitFail: jest.fn()
    };
    anyCtrl.activeDisplayToken = 'tok-1';
    anyCtrl.activeDisplayKey = key;
    anyCtrl.displayInFlight = true;

    const before = { ...emptyState('fp'), ...engine.getState() };
    await anyCtrl.handleDisplayAck({
      token: 'tok-1',
      key: makePhotoKey('ns', 0, 999)
    });

    expect(engine.getState().displayed).toEqual(before.displayed);
    expect(engine.getState().inFlight?.token).toBe('tok-1');
    expect(anyCtrl.playbackStore.commitAck).not.toHaveBeenCalled();
    expect(anyCtrl.displayInFlight).toBe(true);
    expect(anyCtrl.activeDisplayToken).toBe('tok-1');
  });
});
