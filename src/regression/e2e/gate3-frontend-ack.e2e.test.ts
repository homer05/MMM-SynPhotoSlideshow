/**
 * @jest-environment jsdom
 *
 * Gate 3 WP4 – ModuleController ↔ ACK/FAILED bridge (fake socket).
 * Complements gate3-scenario-matrix.e2e.test.ts controller scenarios.
 */

import {
  captureImages,
  createFrontend,
  fireError,
  fireLoad,
  makeImageInfo,
  sentNames
} from '../frontend/helpers';

describe('Gate 3 frontend ACK E2E', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('FE01 DISPLAY → onload → IMAGE_UPDATED with token/key', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      const dom = controller.getDom();
      document.body.appendChild(dom);
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({
          path: 'a.jpg',
          token: 'tok-fe1',
          key: 'g3:0:1'
        })
      );
      fireLoad(capture.images[0]);
      const ack = callbacks.sendSocketNotification.mock.calls.find(
        (c) => c[0] === 'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
      expect(ack?.[1]).toEqual(
        expect.objectContaining({ token: 'tok-fe1', key: 'g3:0:1' })
      );
    } finally {
      capture.restore();
    }
  });

  test('FE02 onerror → IMAGE_FAILED, no UPDATED', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      controller.getDom();
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'b.jpg', token: 'tok-fe2', key: 'g3:0:2' })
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

  test('FE03 empty data → IMAGE_FAILED immediately', () => {
    const { controller, callbacks } = createFrontend();
    controller.getDom();
    controller.socketNotificationReceived(
      'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
      makeImageInfo({
        path: 'empty.jpg',
        data: '',
        token: 'tok-fe3',
        key: 'g3:0:3'
      })
    );
    expect(sentNames(callbacks.sendSocketNotification)).toContain(
      'BACKGROUNDSLIDESHOW_IMAGE_FAILED'
    );
  });

  test('FE04 superseded token ignores stale onload', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      const dom = controller.getDom();
      document.body.appendChild(dom);
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'old.jpg', token: 'old', key: 'g3:0:1' })
      );
      const [first] = capture.images;
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'new.jpg', token: 'new', key: 'g3:0:2' })
      );
      fireLoad(first);
      const acks = callbacks.sendSocketNotification.mock.calls.filter(
        (c) => c[0] === 'BACKGROUNDSLIDESHOW_IMAGE_UPDATED'
      );
      expect(
        acks.every((a) => (a[1] as { token: string }).token !== 'old')
      ).toBe(true);
    } finally {
      capture.restore();
    }
  });

  test('FE05 missing DOM container → IMAGE_FAILED', () => {
    const { controller, callbacks } = createFrontend();
    const capture = captureImages();
    try {
      // Do not call getDom() – no imagesDiv
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ path: 'x.jpg', token: 'tok-fe5', key: 'g3:0:5' })
      );
      fireLoad(capture.images[0]);
      expect(sentNames(callbacks.sendSocketNotification)).toContain(
        'BACKGROUNDSLIDESHOW_IMAGE_FAILED'
      );
    } finally {
      capture.restore();
    }
  });
});
