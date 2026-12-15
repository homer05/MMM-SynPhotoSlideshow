/**
 * @jest-environment node
 *
 * F23 – concurrent photo_metadata.json writes must not drop entries.
 * Synthetic only; no real NAS / GPS / PII.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ExifExtractor from '../../backend/ExifExtractor';

jest.mock('../../backend/Logger');

describe('[F23] metadata write race', () => {
  let dir: string;
  let cacheDir: string;
  let metaPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f23-meta-'));
    cacheDir = path.join(dir, 'img_cache');
    fs.mkdirSync(cacheDir);
    metaPath = path.join(dir, 'photo_metadata.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][F23] concurrent savePhotoMetadata retains all keys', async () => {
    const extractor = new ExifExtractor();
    extractor.initializeMetadataFile(cacheDir);

    const n = 40;
    await Promise.all(
      Array.from({ length: n }, (_, i) =>
        extractor.savePhotoMetadata(i + 1, 0, {
          location: `${50 + i * 0.001}, ${10 + i * 0.001}`,
          captureDate: `2020-01-${String((i % 28) + 1).padStart(2, '0')}T12:00:00.000Z`
        })
      )
    );

    expect(fs.existsSync(metaPath)).toBe(true);
    const db = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Record<
      string,
      { synologyId: number }
    >;
    expect(Object.keys(db)).toHaveLength(n);
    for (let i = 1; i <= n; i++) {
      expect(db[`${i}_0`]).toBeDefined();
      expect(db[`${i}_0`].synologyId).toBe(i);
    }
  });
});
