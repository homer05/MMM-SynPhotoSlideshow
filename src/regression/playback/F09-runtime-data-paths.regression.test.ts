/**
 * @jest-environment node
 *
 * F09 – Runtime data paths resolve under MagicMirror root / DATA_DIR.
 */
import * as path from 'node:path';
import { resolveDataPaths } from '../../backend/playback/DataDirectory';

describe('[F09] runtime data paths (fixed)', () => {
  test('[FIXED][F09] moduleRoot/../.. is MagicMirror root for legacy trackers', () => {
    const moduleRoot = path.join(
      'home',
      'pi',
      'MagicMirror',
      'modules',
      'MMM-SynPhotoSlideshow'
    );
    const paths = resolveDataPaths(moduleRoot);
    expect(paths.mmRoot).toBe(path.resolve(moduleRoot, '..', '..'));
    expect(paths.playbackStateFile).toContain('playback-state.json');
    expect(paths.dataDir).toBe(path.join(moduleRoot, 'data'));
    expect(
      paths.legacyTrackers.some((p) => p.endsWith('filesShownTracker.txt'))
    ).toBe(true);
  });

  test('[FIXED][F09] DATA_DIR override is honored', () => {
    const override = path.resolve('/custom/data');
    const paths = resolveDataPaths(path.resolve('/mod'), override);
    expect(paths.dataDir).toBe(override);
  });
});
