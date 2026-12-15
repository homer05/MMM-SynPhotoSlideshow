/**
 * @jest-environment jsdom
 *
 * F08 – ACK only after onload + DOM insert, with token; onerror → IMAGE_FAILED.
 * Fixed in Gate 2. Historical early-ACK evidence: git history before Gate 2.
 */

import {
  captureImages,
  createFrontend,
  fireError,
  fireLoad,
  makeImageInfo,
  sentNames
} from './helpers';

describe('[F08] display ACK (fixed)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('[FIXED][F08] success ACK only after onload and DOM insertion with token', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      const dom = controller.getDom();
      document.body.appendChild(dom);
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'a.jpg', token: 'tok-a', key: 'ns:0:1' })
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
        expect.objectContaining({ token: 'tok-a', path: 'a.jpg' })
      );
      expect(dom.querySelectorAll('.transition').length).toBeGreaterThan(0);
    } finally {
      capture.restore();
    }
  });

  test('[FIXED][F08] onerror sends IMAGE_FAILED and no success ACK', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      controller.getDom();
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'b.jpg', token: 'tok-b' })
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
  });

  test('[FIXED][F08] empty data sends IMAGE_FAILED immediately', () => {
    const { controller, callbacks } = createFrontend();
    controller.getDom();
    controller.socketNotificationReceived(
      'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
      makeImageInfo({ path: 'empty.jpg', data: '', token: 'tok-e' })
    );
    expect(sentNames(callbacks.sendSocketNotification)).toContain(
      'BACKGROUNDSLIDESHOW_IMAGE_FAILED'
    );
    expect(sentNames(callbacks.sendSocketNotification)).not.toContain(
      'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
    );
  });
});
