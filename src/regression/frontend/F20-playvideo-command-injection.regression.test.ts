/**
 * @jest-environment node
 *
 * F20 – playVideo must not shell-interpolate socket input (FIXED in Gate 2).
 * Historical evidence lived in git history under test.failing assertions.
 */

jest.mock('node:child_process', () => ({
  exec: jest.fn(),
  execFile: jest.fn()
}));
jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: { initialize: jest.fn((payload: unknown) => payload) }
}));
jest.mock('../../backend/BackgroundDownloader');
jest.mock('../../backend/ExifExtractor');
jest.mock('../../backend/ImageCache');
jest.mock('../../backend/MemoryMonitor');
jest.mock('../../backend/ImageDisplayLogger');
jest.mock('../../backend/ImageProcessor');
jest.mock('../../backend/SynologyManager');

import { exec } from 'node:child_process';
import SlideshowController from '../../backend/SlideshowController';

describe('[F20] playVideo command injection (fixed)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('[FIXED][F20] playVideo does not call exec with interpolated input', () => {
    const controller = new SlideshowController(() => undefined);
    expect(() => controller.playVideo('x; touch /tmp/pwned')).not.toThrow();
    expect(exec).not.toHaveBeenCalled();
  });

  test('[FIXED][F20] playVideo rejects non-string payloads safely', () => {
    const controller = new SlideshowController(() => undefined);
    expect(() =>
      controller.playVideo(['x; id'] as unknown as string)
    ).not.toThrow();
    expect(exec).not.toHaveBeenCalled();
  });
});
