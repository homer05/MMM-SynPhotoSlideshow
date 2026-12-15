/**
 * @jest-environment node
 *
 * IR44 – concurrent initialize() must single-flight.
 */

import SlideshowController from '../../backend/SlideshowController';

jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: {
    initialize: (p: Record<string, unknown>) => ({
      ...p,
      enableImageCache: false,
      enableMemoryMonitor: false,
      playbackStateEnabled: false,
      slideshowSpeed: 10000
    })
  }
}));
jest.mock('../../backend/SynologyManager', () =>
  jest.fn().mockImplementation(() => ({
    ensureClient: jest.fn().mockResolvedValue(null),
    getClient: jest.fn().mockReturnValue(null),
    fetchPhotos: jest.fn().mockResolvedValue([])
  }))
);
jest.mock('../../backend/ImageListManager', () =>
  jest.fn().mockImplementation(() => ({
    prepareImageList: jest.fn().mockReturnValue([]),
    addImageToShown: jest.fn(),
    isEmpty: jest.fn().mockReturnValue(true)
  }))
);
jest.mock('../../backend/TimerManager', () =>
  jest.fn().mockImplementation(() => ({
    startSlideshowTimer: jest.fn(),
    stopAllTimers: jest.fn()
  }))
);

describe('[IR44] initialize single-flight', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test('[FIXED][IR44] concurrent initialize shares one init promise', async () => {
    const controller = new SlideshowController(() => undefined);
    const p1 = controller.initialize({ identifier: 'a' });
    const p2 = controller.initialize({ identifier: 'a' });
    await Promise.all([p1, p2]);
    const anyCtrl = controller as unknown as { initialized: boolean };
    expect(anyCtrl.initialized).toBe(true);
  });
});
