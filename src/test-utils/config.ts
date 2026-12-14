/**
 * config.ts
 *
 * Complete ModuleConfig factory for tests, mirroring the module defaults in
 * src/MMM-SynPhotoSlideshow.ts. Uses synthetic, non-routable values only.
 */

import type { ModuleConfig } from '../types';

export const makeConfig = (
  overrides: Partial<ModuleConfig> = {}
): ModuleConfig => ({
  identifier: 'test-module',
  synologyUrl: 'https://nas.invalid',
  synologyAccount: 'synthetic-user',
  synologyPassword: 'synthetic-password',
  synologyAlbumName: '',
  synologyTagNames: [],
  synologyPersonIds: [],
  synologyConceptIds: [],
  synologyGeocodingIds: [],
  synologyShareToken: '',
  synologyMaxPhotos: 1000,
  refreshImageListInterval: 60 * 60 * 1000,
  enableImageCache: false,
  imageCacheMaxSize: 500,
  imageCachePreloadCount: 10,
  imageCachePreloadDelay: 500,
  imageCachePath: undefined,
  backgroundDownloadEnabled: false,
  backgroundDownloadInterval: 60 * 60 * 1000,
  enableMemoryMonitor: false,
  memoryMonitorInterval: 60000,
  memoryThreshold: 0.85,
  slideshowSpeed: 60000,
  randomizeImageOrder: false,
  fitPortraitImages: true,
  showAllImagesBeforeRestart: true,
  sortImagesBy: 'created',
  sortImagesDescending: false,
  showImageInfo: false,
  imageInfo: 'name, date, imagecount',
  imageInfoLocation: 'bottomRight',
  transitionSpeed: '2s',
  showProgressBar: false,
  backgroundSize: 'contain',
  backgroundPosition: 'center',
  transitionImages: false,
  gradient: [],
  horizontalGradient: [],
  radialGradient: [],
  gradientDirection: 'vertical',
  backgroundAnimationEnabled: false,
  backgroundAnimationDuration: '1s',
  backgroundAnimationLoopCount: 'infinite',
  transitions: ['opacity'],
  transitionTimingFunction: 'linear',
  animations: ['slide'],
  changeImageOnResume: false,
  resizeImages: false,
  maxWidth: 1920,
  maxHeight: 1080,
  imageInfoNoFileExt: false,
  useFixedFrame: false,
  frameWidth: '80%',
  frameHeight: '80%',
  framePosition: 'center',
  frameBackgroundColor: '#000',
  mapZoom: 13,
  logLevel: 'error',
  ...overrides
});
