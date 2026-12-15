/**
 * @jest-environment jsdom
 *
 * F26 – Suspend/resume must not mark displayed without ACK.
 */

import {
  captureImages,
  createFrontend,
  fireLoad,
  makeImageInfo,
  sentNames
} from './helpers';

describe('[F26] suspend resume (fixed)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('[FIXED][F26] suspend does not emit success ACK; resume still requires onload', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      controller.getDom();
      controller.suspend();
      expect(sentNames(callbacks.sendSocketNotification)).not.toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );

      controller.resume();
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'r.jpg', token: 'tok-r' })
      );
      expect(sentNames(callbacks.sendSocketNotification)).not.toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
      fireLoad(capture.images[0]);
      expect(sentNames(callbacks.sendSocketNotification)).toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
    } finally {
      capture.restore();
    }
  });
});
