/**
 * @file SlideshowController.test.ts
 * @description Unit tests for SlideshowController (legacy path + control surface).
 * Reliable-playback E2E lives in src/regression/e2e/gate3-controller.e2e.test.ts.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from '@jest/globals';
import type { ModuleConfig } from '../types';

jest.mock('./Logger');
jest.mock('./ImageListManager');
jest.mock('./TimerManager');
jest.mock('./ConfigLoader');
jest.mock('./SynologyManager');
jest.mock('./ImageProcessor');
jest.mock('./ImageCache');
jest.mock('./MemoryMonitor');

import SlideshowController from './SlideshowController';
import Log from './Logger';
import ImageListManager from './ImageListManager';
import TimerManager from './TimerManager';
import ConfigLoader from './ConfigLoader';
import SynologyManager from './SynologyManager';
import ImageProcessor from './ImageProcessor';
import ImageCache from './ImageCache';
import MemoryMonitor from './MemoryMonitor';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockLog = Log as jest.Mocked<typeof Log>;
mockLog.info = jest.fn();
mockLog.error = jest.fn();
mockLog.warn = jest.fn();
mockLog.debug = jest.fn();
mockLog.log = jest.fn();

const mockImageListManager = {
  prepareImageList: jest.fn(() => []) as jest.MockedFunction<any>,
  getNextImage: jest.fn() as jest.MockedFunction<any>,
  getPreviousImage: jest.fn() as jest.MockedFunction<any>,
  isEmpty: jest.fn(() => true) as jest.MockedFunction<any>,
  getList: jest.fn(() => []) as jest.MockedFunction<any>,
  reset: jest.fn() as jest.MockedFunction<any>,
  resetShownImagesTracker: jest.fn() as jest.MockedFunction<any>,
  addImageToShown: jest.fn() as jest.MockedFunction<any>,
  setCurrentBatchOffset: jest.fn() as jest.MockedFunction<any>,
  areAllImagesShown: jest.fn(() => false) as jest.MockedFunction<any>,
  index: 0
};

const mockTimerManager = {
  startSlideshowTimer: jest.fn(),
  stopSlideshowTimer: jest.fn(),
  startRefreshTimer: jest.fn(),
  stopRefreshTimer: jest.fn(),
  stopAllTimers: jest.fn()
};

const mockSynologyManager = {
  fetchPhotos: jest.fn(async () => []),
  getClient: jest.fn(() => null),
  ensureClient: jest.fn(async () => null)
};

const mockImageCache = {
  initialize: jest.fn(async () => undefined),
  preloadImages: jest.fn(),
  evictOldFiles: jest.fn(async () => undefined),
  getCurrentCacheSize: jest.fn(async () => 0)
};

const mockImageProcessor = {
  readFile: jest.fn()
};

const mockMemoryMonitor = {
  start: jest.fn(),
  stop: jest.fn(),
  onCleanupNeeded: jest.fn()
};

const mockConfigLoader = ConfigLoader as jest.Mocked<typeof ConfigLoader>;
/** Unit tests exercise the legacy gather/getNext path (playbackStateEnabled=false). */
mockConfigLoader.initialize = jest.fn((config: Partial<ModuleConfig>) => ({
  playbackStateEnabled: false,
  ...config
})) as typeof ConfigLoader.initialize;

(ImageListManager as jest.Mock).mockImplementation(() => mockImageListManager);
(TimerManager as jest.Mock).mockImplementation(() => mockTimerManager);
(SynologyManager as jest.Mock).mockImplementation(() => mockSynologyManager);
(ImageProcessor as jest.Mock).mockImplementation(() => mockImageProcessor);
(ImageCache as jest.Mock).mockImplementation(() => mockImageCache);
(MemoryMonitor as jest.Mock).mockImplementation(() => mockMemoryMonitor);

describe('SlideshowController', () => {
  let controller: SlideshowController;
  let mockNotificationCallback: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    mockNotificationCallback = jest.fn();
    controller = new SlideshowController(mockNotificationCallback);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('constructor', () => {
    it('should initialize successfully', () => {
      expect(controller).toBeDefined();
    });

    it('should store the notification callback', () => {
      expect(mockNotificationCallback).not.toHaveBeenCalled();
    });
  });

  describe('initialize', () => {
    it('should initialize with valid configuration', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        slideshowSpeed: 5000,
        playbackStateEnabled: false
      };

      await controller.initialize(config);
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 300);
      });

      expect(mockNotificationCallback).toHaveBeenCalled();
    });

    it('should handle initialization with cache enabled', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        enableImageCache: true,
        playbackStateEnabled: false
      };

      await controller.initialize(config);
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 300);
      });

      expect(mockImageCache.initialize).toHaveBeenCalled();
      expect(mockNotificationCallback).toHaveBeenCalled();
    });

    it('should handle initialization with memory monitor enabled', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        enableMemoryMonitor: true,
        playbackStateEnabled: false
      };

      await controller.initialize(config);
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 300);
      });

      expect(mockMemoryMonitor.start).toHaveBeenCalled();
      expect(mockNotificationCallback).toHaveBeenCalled();
    });
  });

  describe('pause', () => {
    it('should pause the slideshow', () => {
      controller.pause();
      expect(mockTimerManager.stopAllTimers).toHaveBeenCalled();
    });
  });

  describe('play', () => {
    it('should resume the slideshow', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      };
      await controller.initialize(config);
      controller.play();
      expect(mockTimerManager.startSlideshowTimer).toHaveBeenCalled();
    });
  });

  describe('getPreviousImage', () => {
    it('should get the previous image', () => {
      controller.getPreviousImage();
      expect(controller).toBeDefined();
    });
  });

  describe('playVideo', () => {
    it('should reject video playback for security (F20)', () => {
      controller.playVideo('/path/to/video.mp4');
      expect(mockLog.warn).toHaveBeenCalledWith(
        expect.stringContaining('playVideo disabled for security')
      );
      expect(mockNotificationCallback).toHaveBeenCalledWith(
        'BACKGROUNDSLIDESHOW_PLAY',
        null
      );
    });
  });

  describe('notification callback', () => {
    it('should call notification callback when sending notifications', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      };

      await controller.initialize(config);
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 300);
      });

      expect(mockNotificationCallback).toHaveBeenCalled();
    });
  });

  describe('gatherImageList', () => {
    it('should send REGISTER_CONFIG notification when synologyUrl is missing', async () => {
      const config = {
        identifier: 'test',
        playbackStateEnabled: false
      } as ModuleConfig;
      await controller.initialize(config);

      await (controller as any).gatherImageList(config, false);

      expect(mockNotificationCallback).toHaveBeenCalledWith(
        'BACKGROUNDSLIDESHOW_REGISTER_CONFIG'
      );
    });

    it('should gather image list and send FILELIST notification', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      } as ModuleConfig;

      (mockSynologyManager.fetchPhotos as any).mockResolvedValueOnce([
        { path: '/photo1.jpg' },
        { path: '/photo2.jpg' }
      ]);
      (mockImageListManager.prepareImageList as any).mockReturnValueOnce([
        { path: '/photo1.jpg', url: null },
        { path: '/photo2.jpg', url: null }
      ]);

      await controller.initialize(config);
      await (controller as any).gatherImageList(config, false);

      expect(mockImageListManager.setCurrentBatchOffset).toHaveBeenCalled();
      expect(mockNotificationCallback).toHaveBeenCalledWith(
        'BACKGROUNDSLIDESHOW_FILELIST',
        expect.objectContaining({
          imageList: expect.any(Array)
        })
      );
    });

    it('should send READY notification when sendNotification is true', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      } as ModuleConfig;

      mockSynologyManager.fetchPhotos.mockResolvedValueOnce([]);
      mockImageListManager.prepareImageList.mockReturnValueOnce([]);

      await controller.initialize(config);
      await (controller as any).gatherImageList(config, true);

      expect(mockNotificationCallback).toHaveBeenCalledWith(
        'BACKGROUNDSLIDESHOW_READY',
        { identifier: 'test-module' }
      );
    });

    it('should preload images when cache is enabled', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        enableImageCache: true,
        playbackStateEnabled: false
      };

      const imageList = [
        { path: '/photo1.jpg', url: 'http://example.com/1' },
        { path: '/photo2.jpg', url: 'http://example.com/2' }
      ];

      mockSynologyManager.fetchPhotos.mockResolvedValueOnce([]);
      mockImageListManager.prepareImageList.mockReturnValueOnce(imageList);

      await controller.initialize(config);
      await (controller as any).gatherImageList(config as ModuleConfig, false);

      expect(mockImageCache.getCurrentCacheSize).toHaveBeenCalled();
      expect(mockImageCache.preloadImages).toHaveBeenCalledWith(
        imageList,
        expect.any(Function)
      );
    });
  });

  describe('getNextImage', () => {
    it('should load images if image list is empty', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        slideshowSpeed: 5000,
        playbackStateEnabled: false
      } as ModuleConfig;

      mockImageListManager.isEmpty.mockReturnValue(true);
      mockSynologyManager.fetchPhotos.mockResolvedValue([]);

      await controller.initialize(config);
      await (controller as any).getNextImage();

      expect(mockSynologyManager.fetchPhotos).toHaveBeenCalled();
    });

    it('should display image when available', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        slideshowSpeed: 5000,
        playbackStateEnabled: false
      } as ModuleConfig;

      const mockImage = {
        path: '/photo1.jpg',
        url: 'http://example.com/1'
      };

      mockImageListManager.isEmpty.mockReturnValue(false);
      mockImageListManager.getNextImage.mockReturnValue(mockImage);
      mockImageListManager.getList.mockReturnValue([mockImage]);
      mockImageListManager.index = 0;

      mockImageProcessor.readFile.mockImplementation((...args: any[]) => {
        const callback = args[1] as (data: string) => void;
        callback('base64data');
      });

      await controller.initialize(config);
      await (controller as any).getNextImage();

      expect(mockNotificationCallback).toHaveBeenCalledWith(
        'BACKGROUNDSLIDESHOW_DISPLAY_IMAGE',
        expect.objectContaining({
          identifier: 'test-module',
          path: '/photo1.jpg',
          data: 'base64data'
        })
      );
    });

    it('should reset shown images tracker when at index 0 and showAllImagesBeforeRestart is true', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        showAllImagesBeforeRestart: true,
        playbackStateEnabled: false
      } as ModuleConfig;

      const mockImage = { path: '/photo1.jpg', url: null };
      mockImageListManager.isEmpty.mockReturnValue(false);
      mockImageListManager.getNextImage.mockReturnValue(mockImage);
      mockImageListManager.getList.mockReturnValue([mockImage]);
      mockImageListManager.index = 0;

      mockImageProcessor.readFile.mockImplementation((...args: any[]) => {
        const callback = args[1] as (data: string) => void;
        callback('data');
      });

      await controller.initialize(config);
      await (controller as any).getNextImage();

      expect(mockImageListManager.resetShownImagesTracker).toHaveBeenCalled();
    });

    it('should add image to shown list when showAllImagesBeforeRestart is true', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        showAllImagesBeforeRestart: true,
        playbackStateEnabled: false
      } as ModuleConfig;

      const mockImage = { path: '/photo1.jpg', url: null };
      mockImageListManager.isEmpty.mockReturnValue(false);
      mockImageListManager.getNextImage.mockReturnValue(mockImage);
      mockImageListManager.getList.mockReturnValue([mockImage]);
      mockImageListManager.index = 1;

      mockImageProcessor.readFile.mockImplementation((...args: any[]) => {
        const callback = args[1] as (data: string) => void;
        callback('data');
      });

      await controller.initialize(config);
      await (controller as any).getNextImage();

      expect(mockImageListManager.addImageToShown).toHaveBeenCalledWith(
        '/photo1.jpg',
        undefined
      );
    });

    it('should schedule retry when no images available', async () => {
      jest.useFakeTimers();

      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      } as ModuleConfig;

      mockImageListManager.isEmpty.mockReturnValue(true);
      mockSynologyManager.fetchPhotos.mockResolvedValue([]);
      mockImageListManager.prepareImageList.mockReturnValue([]);

      await controller.initialize(config);
      // Flush the 200ms initialize setTimeout under fake timers
      await jest.advanceTimersByTimeAsync(250);
      await (controller as any).getNextImage();

      expect(mockLog.warn).toHaveBeenCalledWith(
        expect.stringContaining('No images available')
      );

      jest.useRealTimers();
    });

    it('should not schedule multiple retries', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      } as ModuleConfig;

      mockImageListManager.isEmpty.mockReturnValue(true);
      mockSynologyManager.fetchPhotos.mockResolvedValue([]);
      mockImageListManager.prepareImageList.mockReturnValue([]);

      await controller.initialize(config);

      await (controller as any).getNextImage();
      await (controller as any).getNextImage();

      const warnCalls = mockLog.warn.mock.calls.filter((call: any[]) =>
        String(call[0]).includes('No images available')
      );
      expect(warnCalls.length).toBe(1);
    });

    it('should handle null image from getNextImage', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      } as ModuleConfig;

      mockImageListManager.isEmpty.mockReturnValue(false);
      mockImageListManager.getNextImage.mockReturnValue(null);

      await controller.initialize(config);
      await (controller as any).getNextImage();

      expect(mockLog.error).toHaveBeenCalledWith('Failed to get next image');
    });
  });

  describe('refreshImageList (removed)', () => {
    it('should no longer expose refreshImageList – catalog refresh is internal', () => {
      expect((controller as any).refreshImageList).toBeUndefined();
    });

    it('should expose getDiagnosticsSnapshot instead of legacy refresh API', () => {
      expect(typeof controller.getDiagnosticsSnapshot).toBe('function');
      expect(controller.getDiagnosticsSnapshot()).toBeNull();
    });
  });

  describe('pause and play', () => {
    it('should stop all timers when paused', () => {
      controller.pause();
      expect(mockTimerManager.stopAllTimers).toHaveBeenCalled();
    });

    it('should start slideshow timer when playing', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        slideshowSpeed: 8000,
        playbackStateEnabled: false
      } as ModuleConfig;

      await controller.initialize(config);
      controller.play();

      expect(mockTimerManager.startSlideshowTimer).toHaveBeenCalledWith(
        expect.any(Function),
        8000
      );
      // refreshImageListInterval timer removed with refreshImageList
      expect(mockTimerManager.startRefreshTimer).not.toHaveBeenCalled();
    });

    it('should use default intervals when config values not provided', async () => {
      const config: ModuleConfig = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      } as ModuleConfig;

      await controller.initialize(config);
      controller.play();

      expect(mockTimerManager.startSlideshowTimer).toHaveBeenCalledWith(
        expect.any(Function),
        10000
      );
    });
  });

  describe('memory monitor cleanup callback', () => {
    it('should trigger cache eviction on memory cleanup', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        enableMemoryMonitor: true,
        enableImageCache: true,
        playbackStateEnabled: false
      };

      await controller.initialize(config);

      const [[cleanupCallback]] = mockMemoryMonitor.onCleanupNeeded.mock.calls;
      (cleanupCallback as () => void)();

      expect(mockLog.info).toHaveBeenCalledWith('Running memory cleanup');
      expect(mockImageCache.evictOldFiles).toHaveBeenCalled();
    });

    it('should handle cleanup when cache is not enabled', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        enableMemoryMonitor: true,
        enableImageCache: false,
        playbackStateEnabled: false
      };

      await controller.initialize(config);

      const [[cleanupCallback]] = mockMemoryMonitor.onCleanupNeeded.mock.calls;
      (cleanupCallback as () => void)();

      expect(mockLog.info).toHaveBeenCalledWith('Running memory cleanup');
    });
  });

  describe('integration', () => {
    it('should handle complete initialization and control workflow', async () => {
      const config: Partial<ModuleConfig> = {
        identifier: 'test-module',
        synologyUrl: 'https://synology.example.com',
        playbackStateEnabled: false
      };

      await controller.initialize(config);
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 300);
      });

      controller.pause();
      controller.play();

      expect(mockNotificationCallback).toHaveBeenCalled();
      expect(mockTimerManager.stopAllTimers).toHaveBeenCalled();
      expect(mockTimerManager.startSlideshowTimer).toHaveBeenCalled();
    });
  });
});
