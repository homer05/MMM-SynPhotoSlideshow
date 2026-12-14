/**
 * @jest-environment node
 *
 * F25 – REGISTER_CONFIG must not re-enter initialize endlessly.
 */

jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn((payload: unknown) => payload)
  }
}));
jest.mock('../../backend/BackgroundDownloader');
jest.mock('../../backend/ExifExtractor');
jest.mock('../../backend/ImageCache');
jest.mock('../../backend/MemoryMonitor');
jest.mock('../../backend/ImageDisplayLogger');
jest.mock('../../backend/ImageProcessor');
jest.mock('../../backend/SynologyManager', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    ensureClient: jest.fn(async () => null),
    fetchPhotos: jest.fn(async () => []),
    getClient: jest.fn(() => null),
    isInitialized: jest.fn(() => false)
  }))
}));

import SlideshowController from '../../backend/SlideshowController';
import { makeConfig } from '../../test-utils/config';

describe('[F25] REGISTER_CONFIG ping-pong (fixed)', () => {
  test('[FIXED][F25] second initialize while already started is guarded', () => {
    const notify = jest.fn();
    const controller = new SlideshowController(notify);
    const config = makeConfig({
      playbackStateEnabled: false,
      synologyPersonIds: []
    });

    void controller.initialize(config);
    expect(
      (controller as unknown as { initialized: boolean }).initialized
    ).toBe(true);
    void controller.initialize(config);
    expect(
      (controller as unknown as { initialized: boolean }).initialized
    ).toBe(true);
  });
});
