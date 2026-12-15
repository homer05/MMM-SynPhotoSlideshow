/**
 * node_helper.ts
 *
 * MagicMirror² NodeHelper – thin socket adapter for SlideshowController.
 * Gate 2: validates socket payloads; forwards display ACK / FAILED.
 */

import Log from './backend/Logger';
import SlideshowController from './backend/SlideshowController';
import type { ModuleConfig } from './types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const NodeHelper = require('node_helper');

interface NodeHelperInstance {
  name: string;
  sendSocketNotification: (notification: string, payload?: unknown) => void;
}

interface HelperModule extends NodeHelperInstance {
  controller: SlideshowController | null;
  start: () => void;
  socketNotificationReceived: (notification: string, payload: unknown) => void;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const helperModule: Partial<HelperModule> = {
  controller: null,

  start(this: HelperModule): void {
    Log.info('MMM-SynPhotoSlideshow helper started');
    this.controller = new SlideshowController(
      (notification: string, payload?: unknown) => {
        this.sendSocketNotification(notification, payload);
      }
    );
  },

  socketNotificationReceived(
    this: HelperModule,
    notification: string,
    payload: unknown
  ): void {
    if (!this.controller) {
      Log.error('Controller not initialized');
      return;
    }

    switch (notification) {
      case 'BACKGROUNDSLIDESHOW_REGISTER_CONFIG':
        if (!isPlainObject(payload)) {
          Log.warn('REGISTER_CONFIG ignored: payload must be an object');
          return;
        }
        Log.debug('Received REGISTER_CONFIG notification');
        void this.controller.initialize(payload as Partial<ModuleConfig>);
        break;

      case 'BACKGROUNDSLIDESHOW_PLAY_VIDEO': {
        // F20: never pass unvalidated socket arrays into a shell
        let videoPath: string | null = null;
        if (typeof payload === 'string') {
          videoPath = payload;
        } else if (Array.isArray(payload)) {
          const [first] = payload;
          if (typeof first === 'string') {
            videoPath = first;
          }
        }
        if (videoPath === null) {
          Log.warn('PLAY_VIDEO ignored: invalid payload');
          return;
        }
        this.controller.playVideo(videoPath);
        break;
      }

      case 'BACKGROUNDSLIDESHOW_NEXT_IMAGE':
        void this.controller.getNextImage();
        break;

      case 'BACKGROUNDSLIDESHOW_PREV_IMAGE':
        this.controller.getPreviousImage();
        break;

      case 'BACKGROUNDSLIDESHOW_PAUSE':
        this.controller.pause();
        break;

      case 'BACKGROUNDSLIDESHOW_PLAY':
        this.controller.play();
        break;

      case 'BACKGROUNDSLIDESHOW_IMAGE_UPDATED':
        if (!isPlainObject(payload) || typeof payload.token !== 'string') {
          Log.warn('IMAGE_UPDATED ignored: token required');
          return;
        }
        void this.controller.handleDisplayAck({
          token: payload.token,
          key: typeof payload.key === 'string' ? payload.key : undefined,
          path: typeof payload.path === 'string' ? payload.path : undefined
        });
        break;

      case 'BACKGROUNDSLIDESHOW_IMAGE_FAILED':
        if (!isPlainObject(payload) || typeof payload.token !== 'string') {
          Log.warn('IMAGE_FAILED ignored: token required');
          return;
        }
        void this.controller.handleDisplayFailed({
          token: payload.token,
          key: typeof payload.key === 'string' ? payload.key : undefined,
          path: typeof payload.path === 'string' ? payload.path : undefined,
          reason:
            typeof payload.reason === 'string' ? payload.reason : undefined
        });
        break;

      default:
        Log.warn(`Unknown notification: ${notification}`);
    }
  }
};

module.exports = NodeHelper.create(helperModule);
