/**
 * @jest-environment node
 *
 * F10 – No single-flight around getNextImage / readFile. Concurrent NEXT
 * calls (timer + manual) each start a readFile; there is no in-flight guard.
 *
 * Also documents that isLoadingNextBatch only guards preloadNextBatch(), not
 * the synchronous fallback path in getNextImage (static evidence via source
 * inspection of the flag usage).
 */

jest.mock('../../backend/Logger');

import * as fs from 'node:fs';
import * as path from 'node:path';
import { regressionTest } from '../../test-utils/regression';

const SRC = path.resolve(__dirname, '../../backend/SlideshowController.ts');

describe('[F10] concurrent getNextImage / missing single-flight', () => {
  const source = fs.readFileSync(SRC, 'utf8');

  regressionTest(
    '[REGRESSION][F10] getNextImage has an in-flight / single-flight guard',
    () => {
      // Target: some form of re-entrancy guard around the display path
      expect(
        /isLoadingImage|inFlight|singleFlight|loadingLock/u.test(source)
      ).toBe(true);
    }
  );

  test('[EVIDENCE][F10] isLoadingNextBatch only guards preloadNextBatch, not getNextImage', () => {
    // Flag is checked at the start of preloadNextBatch
    expect(source).toMatch(
      /preloadNextBatch[\s\S]*?if\s*\(\s*!this\.config\s*\|\|\s*this\.isLoadingNextBatch\s*\)/u
    );
    // getNextImage has no equivalent early-return on an in-flight flag
    const getNextImageBody = source.slice(
      source.indexOf('async getNextImage'),
      source.indexOf('getPreviousImage')
    );
    expect(getNextImageBody).not.toMatch(
      /isLoadingImage|inFlight|loadingLock/u
    );
    // Concurrent callers can both reach readFile
    expect(getNextImageBody).toMatch(/this\.imageProcessor\?\.readFile/u);
  });

  test('[EVIDENCE][F10] getNextImage is invoked from the timer without awaiting prior calls', () => {
    expect(source).toMatch(
      /startSlideshowTimer\(\s*\(\)\s*=>\s*\{\s*void this\.getNextImage\(\)/u
    );
  });
});
