/**
 * @jest-environment node
 *
 * F06 (tracker side) – readShownImagesTracker() parses `ID|path` lines but
 * keeps only the path. Two different photos with the same filename collide
 * and the second is permanently filtered as "already shown".
 */

jest.mock('node:fs');
jest.mock('../../backend/Logger');

import FileSystem from 'node:fs';
import ImageListManager from '../../backend/ImageListManager';
import { regressionTest } from '../../test-utils/regression';
import { MemoryTrackerFs, makePhotoItem, playbackConfig } from './helpers';

const DUPLICATE = 'IMG_0001.JPG';

describe('[F06] tracker discards the photo id', () => {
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
    '[REGRESSION][F06] two photos with the same filename both remain playable',
    () => {
      const config = playbackConfig();
      // Photo 3 was shown earlier; photo 8 has the same filename but a new id
      tracker.content = `3|${DUPLICATE}\n`;
      const page = [
        makePhotoItem(3, { path: DUPLICATE }),
        makePhotoItem(8, { path: DUPLICATE }),
        makePhotoItem(9)
      ];

      const result = manager.prepareImageList(page, config, false);
      expect(result.map((p) => p.synologyId)).toEqual([8, 9]);
    }
  );

  test('[EVIDENCE][F06] photo 8 is filtered because its path matches the tracker entry of photo 3', () => {
    const config = playbackConfig();
    tracker.content = `3|${DUPLICATE}\n`;
    const page = [
      makePhotoItem(3, { path: DUPLICATE }),
      makePhotoItem(8, { path: DUPLICATE }),
      makePhotoItem(9)
    ];

    const result = manager.prepareImageList(page, config, false);

    expect(result.map((p) => p.synologyId)).toEqual([9]);
    expect(result).toHaveLength(1);
  });
});
