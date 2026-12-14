/**
 * @jest-environment node
 *
 * F09 – Runtime data paths resolve to the MagicMirror root, not the module
 * directory, because the rollup bundle sets __dirname to the module root and
 * the code walks `__dirname/../..`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { regressionTest } from '../../test-utils/regression';

const MODULE_ROOT = '/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow';
const MM_ROOT = '/home/pi/MagicMirror';

/** Same expression the production code uses for tracker / cache / metadata */
const walkUp = (...parts: string[]): string =>
  path.posix.join(MODULE_ROOT, '..', '..', ...parts);

describe('[F09] runtime data paths', () => {
  regressionTest(
    '[REGRESSION][F09] tracker, cache and metadata resolve under the module root',
    () => {
      // Target: everything lives under the module (or a configured DATA_DIR)
      expect(walkUp('filesShownTracker.txt')).toBe(
        path.posix.join(MODULE_ROOT, 'filesShownTracker.txt')
      );
      expect(walkUp('.image-cache')).toBe(
        path.posix.join(MODULE_ROOT, '.image-cache')
      );
      expect(walkUp('photo_metadata.json')).toBe(
        path.posix.join(MODULE_ROOT, 'photo_metadata.json')
      );
    }
  );

  test('[EVIDENCE][F09] tracker/cache/metadata resolve to the MagicMirror root; .env stays in the module', () => {
    expect(walkUp('filesShownTracker.txt')).toBe(
      path.posix.join(MM_ROOT, 'filesShownTracker.txt')
    );
    expect(walkUp('.image-cache')).toBe(
      path.posix.join(MM_ROOT, '.image-cache')
    );
    expect(walkUp('photo_metadata.json')).toBe(
      path.posix.join(MM_ROOT, 'photo_metadata.json')
    );
    // .env uses __dirname directly (correct)
    expect(path.posix.join(MODULE_ROOT, '.env')).toBe(
      '/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/.env'
    );
  });

  test('[EVIDENCE][F09] built node_helper.js embeds __dirname/../.. for tracker and cache', () => {
    const bundle = path.resolve(__dirname, '../../../node_helper.js');
    if (!fs.existsSync(bundle)) {
      // Build was not run in this environment – soft skip
      expect(fs.existsSync(bundle)).toBe(false);
      return;
    }
    const source = fs.readFileSync(bundle, 'utf8');
    // Tracker: moduleDir = join(__dirname,'..','..'); join(moduleDir, 'filesShownTracker.txt')
    expect(source).toMatch(
      /join\(__dirname,\s*['"]\.\.['"],\s*['"]\.\.['"]\)/u
    );
    expect(source).toMatch(/filesShownTracker\.txt/u);
    expect(source).toMatch(/['"]\.image-cache['"]/u);
    // .env stays next to the bundle
    expect(source).toMatch(/join\(__dirname,\s*['"]\.env['"]\)/u);
  });
});
