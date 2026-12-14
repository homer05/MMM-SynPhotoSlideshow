/**
 * @jest-environment node
 *
 * F02 – switchToNextBatch() takes over the preloaded batch but never updates
 * currentBatchOffset, so the next preload re-requests the same offset.
 */

jest.mock('node:fs');
jest.mock('../../backend/Logger');

import FileSystem from 'node:fs';
import ImageListManager from '../../backend/ImageListManager';
import { regressionTest } from '../../test-utils/regression';
import { MemoryTrackerFs, makePhotoItems, playbackConfig } from './helpers';

describe('[F02] switchToNextBatch does not update offset', () => {
  let tracker: MemoryTrackerFs;
  let manager: ImageListManager;

  beforeEach(() => {
    jest.clearAllMocks();
    tracker = new MemoryTrackerFs();
    Object.assign(FileSystem, {
      existsSync: tracker.existsSync,
      readFileSync: tracker.readFileSync,
      appendFileSync: tracker.appendFileSync,
      writeFileSync: tracker.writeFileSync,
      mkdirSync: tracker.mkdirSync
    });
    manager = new ImageListManager();
  });

  regressionTest(
    '[REGRESSION][F02] switchToNextBatch advances currentBatchOffset to the preloaded page',
    () => {
      const config = playbackConfig({ synologyMaxPhotos: 50 });
      manager.prepareImageList(makePhotoItems(50, 1), config, false);
      manager.setCurrentBatchOffset(0);
      manager.prepareImageList(makePhotoItems(50, 51), config, true); // preload
      manager.switchToNextBatch();

      expect(manager.getCurrentBatchOffset()).toBe(50);
    }
  );

  test('[EVIDENCE][F02] after switchToNextBatch the offset stays at 0', () => {
    const config = playbackConfig({ synologyMaxPhotos: 50 });
    manager.prepareImageList(makePhotoItems(50, 1), config, false);
    manager.setCurrentBatchOffset(0);
    manager.prepareImageList(makePhotoItems(50, 51), config, true);
    expect(manager.hasNextBatchPreloaded()).toBe(true);

    manager.switchToNextBatch();

    expect(manager.getList()).toHaveLength(50);
    expect(manager.getList()[0].synologyId).toBe(51);
    expect(manager.getCurrentBatchOffset()).toBe(0);
  });
});
