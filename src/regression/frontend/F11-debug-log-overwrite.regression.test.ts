/**
 * @jest-environment node
 *
 * F11 – ImageDisplayLogger must append across re-init (REGISTER_CONFIG / reload).
 * Fixed in Gate 3 (Package D / F11 log append). Evidence of historical truncate
 * lives in git history before that fix.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import ImageDisplayLogger from '../../backend/ImageDisplayLogger';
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

  test('[FIXED][F11] re-initialising the logger preserves previous entries', async () => {
    await writeOneEntry();
    expect(fs.readFileSync(logPath, 'utf8')).toMatch(/synthetic\.jpg/u);

    await writeOneEntry();

    const lines = fs
      .readFileSync(logPath, 'utf8')
      .split(/\r?\n/u)
      .filter((line) => line.includes('synthetic.jpg'));
    expect(lines.length).toBeGreaterThanOrEqual(2);
  });

  test('[FIXED][F11] second initialize still leaves header and both entries', async () => {
    await writeOneEntry();
    await writeOneEntry();
    const afterSecond = fs.readFileSync(logPath, 'utf8');
    const dataLines = afterSecond
      .split(/\r?\n/u)
      .filter((line) => line.includes('synthetic.jpg'));
    expect(dataLines).toHaveLength(2);
    expect(afterSecond).toMatch(/Anzeige-Datum|display-success/u);
  });
});
