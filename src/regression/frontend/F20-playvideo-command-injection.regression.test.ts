/**
 * @jest-environment node
 *
 * F20 – SlideshowController.playVideo() builds an omxplayer shell command
 * with unsanitized input from the socket payload (remote code execution).
 */

jest.mock('node:child_process', () => ({
  exec: jest.fn()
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
import { regressionTest } from '../../test-utils/regression';

describe('[F20] playVideo command injection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  regressionTest(
    '[REGRESSION][F20] playVideo rejects shell metacharacters and does not call exec with them',
    () => {
      const controller = new SlideshowController(() => undefined);
      expect(() => controller.playVideo('x; touch /tmp/pwned')).toThrow();
      expect(exec).not.toHaveBeenCalled();
    }
  );

  test('[EVIDENCE][F20] payload with shell metacharacters is interpolated into the exec command', () => {
    const controller = new SlideshowController(() => undefined);
    controller.playVideo('x; touch /tmp/pwned');

    expect(exec).toHaveBeenCalledTimes(1);
    const command = (exec as unknown as jest.Mock).mock.calls[0][0] as string;
    expect(command).toContain('x; touch /tmp/pwned');
    expect(command).toMatch(/^omxplayer /u);
  });
});
