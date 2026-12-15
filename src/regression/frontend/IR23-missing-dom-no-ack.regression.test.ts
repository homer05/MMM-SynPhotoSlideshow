/**
 * @jest-environment jsdom
 *
 * IR23 – No success ACK when imagesDiv is missing / append did not happen.
 */

import {
  captureImages,
  createFrontend,
  fireLoad,
  makeImageInfo,
  sentNames
} from './helpers';

describe('[IR23] missing DOM container', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('[FIXED][IR23] FAILED when imagesDiv is null; no IMAGE_UPDATED', () => {
    const { controller, callbacks } = createFrontend();
    // Deliberately skip getDom() so imagesDiv stays null
    const capture = captureImages();
    try {
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({
          path: 'x.jpg',
          token: 'tok-dom',
          data: 'data:image/jpeg;base64,xx'
        })
      );
      if (capture.images[0]) {
        fireLoad(capture.images[0]);
      }
      expect(sentNames(callbacks.sendSocketNotification)).toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_FAILED'
      );
      expect(sentNames(callbacks.sendSocketNotification)).not.toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
    } finally {
      capture.restore();
    }
  });
});
