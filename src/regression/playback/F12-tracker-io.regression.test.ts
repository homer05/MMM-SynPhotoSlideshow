/**
 * @jest-environment node
 *
 * F12 – addImageToShown() does existsSync + appendFileSync + a full
 * readFileSync of the tracker after every append (O(n) I/O per image).
 */

jest.mock('node:fs');
jest.mock('../../backend/Logger');

import FileSystem from 'node:fs';
import ImageListManager from '../../backend/ImageListManager';
import { regressionTest } from '../../test-utils/regression';
import { MemoryTrackerFs } from './helpers';

describe('[F12] tracker I/O', () => {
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
    '[REGRESSION][F12] appending N photos does not re-read the whole tracker N times',
    () => {
      for (let id = 1; id <= 20; id++) {
        manager.addImageToShown(`SYN_${id}.jpg`, id);
      }
      // Target: at most a constant number of full reads (e.g. on load), not one per append
      expect(tracker.readFileSync.mock.calls.length).toBeLessThan(5);
    }
  );

  test('[EVIDENCE][F12] each of 20 appends triggers existsSync + appendFileSync + readFileSync', () => {
    for (let id = 1; id <= 20; id++) {
      manager.addImageToShown(`SYN_${id}.jpg`, id);
    }

    expect(tracker.appendFileSync).toHaveBeenCalledTimes(19); // first write creates the file
    expect(tracker.writeFileSync).toHaveBeenCalledTimes(1);
    expect(tracker.existsSync.mock.calls.length).toBeGreaterThanOrEqual(20);
    expect(tracker.readFileSync).toHaveBeenCalledTimes(20);
    expect(tracker.lines()).toHaveLength(20);
  });
});
