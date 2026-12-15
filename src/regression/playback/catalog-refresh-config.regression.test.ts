/**
 * @jest-environment node
 *
 * CATALOG_REFRESH_INTERVAL defaults to 1h; explicit 0 disables.
 */

import ConfigLoader from '../../backend/ConfigLoader';
import { DEFAULT_CATALOG_REFRESH_INTERVAL_MS } from '../../backend/playback/types';

jest.mock('../../backend/Logger');

describe('catalog refresh config defaults', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  test('unset CATALOG_REFRESH_INTERVAL defaults to 3600000', () => {
    delete process.env.CATALOG_REFRESH_INTERVAL;
    const merged = ConfigLoader.mergeEnvWithConfig({
      identifier: 'x'
    } as never);
    expect(merged.catalogRefreshInterval).toBe(
      DEFAULT_CATALOG_REFRESH_INTERVAL_MS
    );
  });

  test('CATALOG_REFRESH_INTERVAL=0 disables (stays 0)', () => {
    process.env.CATALOG_REFRESH_INTERVAL = '0';
    const merged = ConfigLoader.mergeEnvWithConfig({
      identifier: 'x'
    } as never);
    expect(merged.catalogRefreshInterval).toBe(0);
  });

  test('NEW_PHOTO_PLAYBACK_MODE and interval defaults', () => {
    delete process.env.NEW_PHOTO_PLAYBACK_MODE;
    delete process.env.NEW_PHOTO_INTERLEAVE_INTERVAL;
    const merged = ConfigLoader.mergeEnvWithConfig({
      identifier: 'x'
    } as never);
    expect(merged.newPhotoPlaybackMode).toBe('interleave');
    expect(merged.newPhotoInterleaveInterval).toBe(5);
  });
});
