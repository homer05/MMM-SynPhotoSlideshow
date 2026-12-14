/**
 * @jest-environment node
 *
 * RC1 – Batch oscillation (F02 + F03 combined).
 *
 * Replays the controller's paging algorithm against ImageListManager:
 *   nextOffset = currentBatchOffset + BATCH
 *   switchToNextBatch() does NOT update currentBatchOffset (F02)
 *   when a page is fully shown, prepareImageList resets the tracker (F03)
 *
 * Consequence: after page 0 and page 1 the offset never reaches 2*BATCH, so
 * photos at offset >= 2*BATCH are never loaded. The tracker is wiped and
 * earlier pages are replayed.
 */

jest.mock('node:fs');
jest.mock('../../backend/Logger');

import FileSystem from 'node:fs';
import ImageListManager from '../../backend/ImageListManager';
import { regressionTest } from '../../test-utils/regression';
import { MemoryTrackerFs, makePhotoItems, playbackConfig } from './helpers';

const BATCH = 50;
const TOTAL = 150;

/**
 * Minimal replay of SlideshowController preload / switch / fallback logic.
 * Returns the set of offsets that were requested and the ids that appeared.
 */
const replayControllerPaging = (
  manager: ImageListManager,
  catalog: ReturnType<typeof makePhotoItems>,
  slides: number
): { offsets: number[]; shown: number[]; resets: number } => {
  const config = playbackConfig({ synologyMaxPhotos: BATCH });
  const offsets: number[] = [];
  const shown: number[] = [];
  let resets = 0;

  const fetchPage = (offset: number, preload: boolean): number => {
    offsets.push(offset);
    const page = catalog.slice(offset, offset + BATCH);
    const before = (manager as unknown as { alreadyShownSet: Set<string> })
      .alreadyShownSet.size;
    manager.prepareImageList(page, config, preload);
    // Detect a tracker wipe: prepareImageList reset when page was fully shown
    if (
      !preload &&
      page.length > 0 &&
      manager.getList().length === page.length &&
      before > 0
    ) {
      // Approximate: if every path of the page was already shown, a reset happened
      resets++;
    }
    return page.length;
  };

  // Initial gather (offset 0)
  fetchPage(0, false);
  manager.setCurrentBatchOffset(0);

  for (let slide = 0; slide < slides; slide++) {
    const image = manager.getNextImage();
    if (image) {
      shown.push(image.synologyId as number);
      manager.addImageToShown(image.path, image.synologyId);
    }

    const remaining = manager.getList().length - manager.index;
    if (remaining <= 2 && !manager.hasNextBatchPreloaded()) {
      const nextOffset = manager.getCurrentBatchOffset() + BATCH;
      fetchPage(nextOffset, true);
    }

    if (manager.areAllImagesShown()) {
      if (manager.hasNextBatchPreloaded()) {
        manager.switchToNextBatch();
        // BUG F02: offset is NOT updated here
      } else {
        const nextOffset = manager.getCurrentBatchOffset() + BATCH;
        const count = fetchPage(nextOffset, false);
        if (count === 0) {
          // Controller treats this as end-of-catalog and resets
          manager.resetShownImagesTracker();
          resets++;
          fetchPage(0, false);
          manager.setCurrentBatchOffset(0);
        } else {
          manager.setCurrentBatchOffset(nextOffset);
        }
      }
    }
  }

  return { offsets, shown, resets };
};

describe('[RC1] batch oscillation', () => {
  let tracker: MemoryTrackerFs;
  let manager: ImageListManager;
  let catalog: ReturnType<typeof makePhotoItems>;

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
    catalog = makePhotoItems(TOTAL);
  });

  regressionTest(
    '[REGRESSION][RC1] after TOTAL slides every photo is shown exactly once and offset reaches 100',
    () => {
      const { offsets, shown } = replayControllerPaging(
        manager,
        catalog,
        TOTAL
      );
      expect(new Set(shown).size).toBe(TOTAL);
      expect(Math.max(...offsets)).toBeGreaterThanOrEqual(100);
    }
  );

  test('[EVIDENCE][RC1] 200 slides: offset 50 re-requested; tracker wiped; repeats within the run', () => {
    const { offsets, shown } = replayControllerPaging(manager, catalog, 200);

    // F02: after switchToNextBatch the stale offset makes the same page reload
    expect(offsets.filter((o) => o === 50).length).toBeGreaterThan(1);
    // F03: tracker wiped (empty writeFileSync) at least once mid-run
    const wipes = tracker.writeFileSync.mock.calls.filter(
      (call) => String(call[1]) === ''
    );
    expect(wipes.length).toBeGreaterThan(0);
    // Not a clean single pass over the catalog
    expect(new Set(shown).size).toBeLessThan(shown.length);
    expect(new Set(shown).size).toBeLessThan(TOTAL);
  });
});
