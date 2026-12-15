/**
 * @jest-environment node
 *
 * F11 – re-init must not truncate an existing display log.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ImageDisplayLogger from '../../backend/ImageDisplayLogger';

jest.mock('../../backend/Logger');

describe('[F11] display log append/rotate', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f11-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][F11] second enable keeps prior lines', async () => {
    const cacheDir = path.join(dir, 'img_cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const logger = new ImageDisplayLogger(cacheDir);
    logger.setEnabled(true);
    await logger.logEvent(
      'display-success',
      {
        identifier: 'm',
        path: 'a.jpg'
      },
      1
    );

    const logger2 = new ImageDisplayLogger(cacheDir);
    logger2.setEnabled(true);
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), 20);
    });
    await logger2.logEvent(
      'display-success',
      {
        identifier: 'm',
        path: 'b.jpg'
      },
      2
    );

    const logPath = path.join(dir, 'image_display_debug.log');
    const text = fs.readFileSync(logPath, 'utf8');
    expect(text).toContain('a.jpg');
    expect(text).toContain('b.jpg');
    const lines = text.trim().split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
  });
});
