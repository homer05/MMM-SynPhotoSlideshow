/**
 * @jest-environment jsdom
 *
 * F08 – ModuleController sends BACKGROUNDSLIDESHOW_IMAGE_UPDATED immediately
 * after setting image.src, before onload and before the image is appended to
 * the DOM. onerror only logs; empty data still produces a success ACK.
 */

import { regressionTest } from '../../test-utils/regression';
import {
  captureImages,
  createFrontend,
  fireError,
  fireLoad,
  makeImageInfo,
  sentNames
} from './helpers';

describe('[F08] early display ACK', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  regressionTest(
    '[REGRESSION][F08] success ACK is sent only after onload and DOM insertion and carries a token',
    () => {
      const { controller, callbacks } = createFrontend();
      const capture = captureImages();
      try {
        controller.getDom();
        controller.socketNotificationReceived(
          'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
          makeImageInfo({ path: 'a.jpg' })
        );

        expect(sentNames(callbacks.sendSocketNotification)).not.toContain(
          'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
        );
        expect(capture.images).toHaveLength(1);

        fireLoad(capture.images[0]);

        const ack = callbacks.sendSocketNotification.mock.calls.find(
          (call) => call[0] === 'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
        );
        expect(ack).toBeDefined();
        expect(ack?.[1]).toEqual(
          expect.objectContaining({ token: expect.anything() })
        );
        expect(document.querySelectorAll('.transition').length).toBeGreaterThan(
          0
        );
      } finally {
        capture.restore();
      }
    }
  );

  regressionTest(
    '[REGRESSION][F08] onerror sends IMAGE_FAILED and no success ACK',
    () => {
      const { controller, callbacks } = createFrontend();
      const capture = captureImages();
      try {
        controller.getDom();
        controller.socketNotificationReceived(
          'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
          makeImageInfo({ path: 'b.jpg' })
        );
        fireError(capture.images[0]);

        expect(sentNames(callbacks.sendSocketNotification)).toContain(
          'BACKGROUNDSLIDESHOW_IMAGE_FAILED'
        );
        expect(sentNames(callbacks.sendSocketNotification)).not.toContain(
          'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
        );
      } finally {
        capture.restore();
      }
    }
  );

  test('[EVIDENCE][F08] IMAGE_UPDATED is sent synchronously before onload, payload has no token', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      controller.getDom();
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'c.jpg' })
      );

      // ACK already sent, image not yet loaded, nothing in the DOM
      expect(sentNames(callbacks.sendSocketNotification)).toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
      const ack = callbacks.sendSocketNotification.mock.calls.find(
        (call) => call[0] === 'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
      expect(ack?.[1]).toEqual({ url: 'c.jpg' });
      expect(document.querySelectorAll('.transition')).toHaveLength(0);

      fireLoad(capture.images[0]);
      // Still only one ACK (the early one); no second ACK after load
      expect(
        callbacks.sendSocketNotification.mock.calls.filter(
          (call) => call[0] === 'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
        )
      ).toHaveLength(1);
    } finally {
      capture.restore();
    }
  });

  test('[EVIDENCE][F08] onerror still leaves the early success ACK in place', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      controller.getDom();
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'd.jpg', data: '' })
      );
      fireError(capture.images[0]);

      expect(sentNames(callbacks.sendSocketNotification)).toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
      expect(sentNames(callbacks.sendSocketNotification)).not.toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_FAILED'
      );
    } finally {
      capture.restore();
    }
  });
});
