/**
 * @jest-environment node
 *
 * F03 – prepareImageList() resets the whole shown tracker when the current
 * batch contains only already-shown images, even though the catalog is not
 * finished (other pages still have unseen photos).
 */

jest.mock('node:fs');
jest.mock('../../backend/Logger');

import FileSystem from 'node:fs';
import ImageListManager from '../../backend/ImageListManager';
import { regressionTest } from '../../test-utils/regression';
import { MemoryTrackerFs, makePhotoItems, playbackConfig } from './helpers';

describe('[F03] premature tracker reset', () => {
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
    '[REGRESSION][F03] prepareImageList does not wipe the tracker when a single page is exhausted',
    () => {
      const config = playbackConfig();
      const page0 = makePhotoItems(10, 1);
      // Mark every photo of page 0 as shown
      tracker.content = `${page0.map((p) => `${p.synologyId}|${p.path}`).join('\n')}\n`;

      manager.prepareImageList(page0, config, false);

      expect(tracker.lines()).toHaveLength(10);
      expect(manager.getList()).toHaveLength(0);
    }
  );

  test('[EVIDENCE][F03] when a page is fully shown the tracker is wiped and the page is reused', () => {
    const config = playbackConfig();
    const page0 = makePhotoItems(10, 1);
    tracker.content = `${page0.map((p) => `${p.synologyId}|${p.path}`).join('\n')}\n`;

    const result = manager.prepareImageList(page0, config, false);

    expect(tracker.lines()).toHaveLength(0);
    expect(result).toHaveLength(10);
    expect(manager.getList()).toHaveLength(10);
  });
});
