/**
 * @jest-environment jsdom
 *
 * IR28 – Do not log full base64 image payloads.
 */

import { captureImages, createFrontend, makeImageInfo } from './helpers';

describe('[IR28] no base64 logging', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('[FIXED][IR28] displayImage logs data length, not the payload', () => {
    const { controller, log } = createFrontend();
    controller.getDom();
    const capture = captureImages();
    try {
      const data = `data:image/jpeg;base64,${'AAAA'.repeat(500)}`;
      controller.socketNotificationReceived(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        makeImageInfo({ data, token: 't' })
      );
      const logged = log.log.mock.calls.flat().map(String).join(' ');
      expect(logged).not.toContain('AAAA'.repeat(20));
      expect(logged).toContain('src length');
    } finally {
      capture.restore();
    }
  });
});
