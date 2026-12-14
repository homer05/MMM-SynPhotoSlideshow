/**
 * @jest-environment node
 *
 * F11 – ImageDisplayLogger.initializeLogFile() uses writeFile(), so every
 * re-init (e.g. REGISTER_CONFIG / frontend reload) truncates the log.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import ImageDisplayLogger from '../../backend/ImageDisplayLogger';
import { regressionTest } from '../../test-utils/regression';
import { makeTempDir, removeTempDir } from './helpers';

jest.mock('../../backend/Logger');

describe('[F11] debug log overwrite', () => {
  let tmp: string;
  let cacheDir: string;
  let logPath: string;

  beforeEach(() => {
    tmp = makeTempDir('f11');
    cacheDir = path.join(tmp, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    logPath = path.join(tmp, 'image_display_debug.log');
  });

  afterEach(() => {
    removeTempDir(tmp);
  });

  const writeOneEntry = async (): Promise<void> => {
    const logger = new ImageDisplayLogger(cacheDir);
    logger.setEnabled(true);
    // Wait for the async initializeLogFile to finish
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), 50);
    });
    await logger.logImageDisplay(
      {
        identifier: 'test',
        path: 'synthetic.jpg',
        data: '',
        index: 1,
        total: 1
      },
      42
    );
  };

  regressionTest(
    '[REGRESSION][F11] re-initialising the logger preserves previous entries',
    async () => {
      await writeOneEntry();
      expect(fs.readFileSync(logPath, 'utf8')).toMatch(/synthetic\.jpg/u);

      // Second logger instance (as on REGISTER_CONFIG)
      await writeOneEntry();

      const lines = fs
        .readFileSync(logPath, 'utf8')
        .split(/\r?\n/u)
        .filter((line) => line.includes('synthetic.jpg'));
      expect(lines.length).toBeGreaterThanOrEqual(2);
    }
  );

  test('[EVIDENCE][F11] second initialize truncates the log back to the header', async () => {
    await writeOneEntry();
    const afterFirst = fs.readFileSync(logPath, 'utf8');
    expect(afterFirst).toMatch(/synthetic\.jpg/u);

    await writeOneEntry();
    const afterSecond = fs.readFileSync(logPath, 'utf8');
    // Header present, but only one data line (the first entry was wiped)
    const dataLines = afterSecond
      .split(/\r?\n/u)
      .filter((line) => line.includes('synthetic.jpg'));
    expect(dataLines).toHaveLength(1);
    expect(afterSecond.startsWith('Anzeige-Datum')).toBe(true);
  });
});
