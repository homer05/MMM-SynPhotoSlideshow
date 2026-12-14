/**
 * @jest-environment node
 *
 * F04 / F18 – SlideshowController.getNextImage() calls addImageToShown() and
 * arms the slideshow timer before readFile completes. A failed download
 * (callback(null) → data:'') is still marked as shown and still triggers
 * DISPLAY_IMAGE.
 */

jest.mock('exiftool-vendored', () => ({ ExifTool: jest.fn() }), {
  virtual: true
});
jest.mock('exifr', () => ({}), { virtual: true });
jest.mock('node:fs');
jest.mock('../../backend/Logger');
jest.mock('../../backend/ConfigLoader', () => ({
  __esModule: true,
  default: { initialize: jest.fn((payload: unknown) => payload) }
}));
jest.mock('../../backend/ImageProcessor');
jest.mock('../../backend/SynologyManager');
jest.mock('../../backend/BackgroundDownloader');
jest.mock('../../backend/ExifExtractor');
jest.mock('../../backend/ImageCache');
jest.mock('../../backend/MemoryMonitor');
jest.mock('../../backend/ImageDisplayLogger');

import FileSystem from 'node:fs';
import SlideshowController from '../../backend/SlideshowController';
import SynologyManager from '../../backend/SynologyManager';
import ImageProcessor from '../../backend/ImageProcessor';
import { regressionTest } from '../../test-utils/regression';
import { MemoryTrackerFs, makePhotoItems, playbackConfig } from './helpers';

describe('[F04] mark shown before successful display', () => {
  let tracker: MemoryTrackerFs;
  let readFileImpl: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    tracker = new MemoryTrackerFs();
    Object.assign(FileSystem, {
      existsSync: tracker.existsSync,
      readFileSync: tracker.readFileSync,
      appendFileSync: tracker.appendFileSync,
      writeFileSync: tracker.writeFileSync,
      mkdirSync: tracker.mkdirSync
    });

    const catalog = makePhotoItems(3);
    (SynologyManager as unknown as jest.Mock).mockImplementation(() => ({
      fetchPhotos: jest.fn(async () => catalog),
      getClient: jest.fn(() => null)
    }));

    readFileImpl = jest.fn();
    (ImageProcessor as unknown as jest.Mock).mockImplementation(() => ({
      readFile: readFileImpl
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  regressionTest(
    '[REGRESSION][F04] a failed readFile does not mark the photo as shown and does not send DISPLAY_IMAGE',
    async () => {
      readFileImpl.mockImplementation(
        (_path: string, callback: (data: string | null) => void) => {
          callback(null);
        }
      );

      const notifications: string[] = [];
      const controller = new SlideshowController((notification) => {
        notifications.push(notification);
      });
      await controller.initialize(
        playbackConfig({ slideshowSpeed: 1000, synologyMaxPhotos: 3 })
      );
      await jest.advanceTimersByTimeAsync(200);

      expect(notifications).not.toContain('BACKGROUNDSLIDESHOW_DISPLAY_IMAGE');
      expect(tracker.lines()).toHaveLength(0);
    }
  );

  test('[EVIDENCE][F04] failed readFile still sends DISPLAY_IMAGE with empty data and appends the tracker', async () => {
    readFileImpl.mockImplementation(
      (_path: string, callback: (data: string | null) => void) => {
        callback(null);
      }
    );

    const payloads: { path: string; data: string }[] = [];
    const controller = new SlideshowController((notification, payload) => {
      if (notification === 'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE') {
        payloads.push(payload as { path: string; data: string });
      }
    });
    await controller.initialize(
      playbackConfig({ slideshowSpeed: 1000, synologyMaxPhotos: 3 })
    );
    await jest.advanceTimersByTimeAsync(200);

    expect(payloads).toHaveLength(1);
    expect(payloads[0].data).toBe('');
    expect(tracker.lines().length).toBeGreaterThanOrEqual(1);
    // Timer was armed even though the download failed
    expect(readFileImpl).toHaveBeenCalled();
  });

  test('[EVIDENCE][F18] addImageToShown runs before a delayed readFile callback', async () => {
    let callback: ((data: string | null) => void) | null = null;
    readFileImpl.mockImplementation(
      (_path: string, cb: (data: string | null) => void) => {
        callback = cb;
      }
    );

    const controller = new SlideshowController(() => undefined);
    await controller.initialize(
      playbackConfig({ slideshowSpeed: 1000, synologyMaxPhotos: 3 })
    );
    await jest.advanceTimersByTimeAsync(200);

    // Callback has not fired yet, but the tracker already has an entry
    expect(callback).not.toBeNull();
    expect(tracker.lines().length).toBeGreaterThanOrEqual(1);
  });
});
