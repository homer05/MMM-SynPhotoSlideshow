/**
 * @jest-environment node
 *
 * IR33 – Cache hit must serve without a Synology client / URL.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ImageProcessor from '../../backend/ImageProcessor';
import ImageCache from '../../backend/ImageCache';
import type { ModuleConfig } from '../../types';

jest.mock('../../backend/Logger');
jest.mock('../../backend/ExifExtractor', () =>
  jest.fn().mockImplementation(() => ({
    initializeMetadataFile: jest.fn(),
    loadMetadataFromDatabase: jest.fn().mockResolvedValue(null),
    extractMetadata: jest.fn().mockResolvedValue(undefined),
    extractAndSaveMetadata: jest.fn().mockResolvedValue(undefined),
    checkAndLogGeocodingUrl: jest.fn()
  }))
);

describe('[IR33] cache-first offline load', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir33-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR33] readFile serves cache hit with null client and null url', async () => {
    const config = {
      enableImageCache: true,
      imageCachePath: dir,
      resizeImages: false
    } as ModuleConfig;

    const cache = new ImageCache(config);
    await cache.initialize();
    const jpeg = Buffer.from([
      0xff,
      0xd8,
      0xff,
      0xd9 // minimal JPEG SOI/EOI
    ]);
    await cache.set('thumbnail_42_0', jpeg, '.jpg', 42, 0);

    const processor = new ImageProcessor(config, cache);
    const data = await new Promise<string | null>((resolve) => {
      void processor.readFile(
        'ignored.jpg',
        (result) => resolve(result),
        null,
        null,
        42,
        0
      );
    });

    expect(data).toBeTruthy();
    expect(data!.startsWith('data:image/')).toBe(true);
  });
});
