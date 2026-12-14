/**
 * @jest-environment node
 *
 * IR37 – exhausted global failure budget schedules recovery, not a dead stop.
 */

import {
  computeBackoffMs,
  DEFAULT_NAS_RECOVERY_BASE_MS,
  DEFAULT_NAS_RECOVERY_MAX_MS
} from '../../backend/playback/RetryPolicy';

describe('[IR37] NAS recovery scheduling', () => {
  test('[FIXED][IR37] recovery backoff stays within bounds', () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const ms = computeBackoffMs({
        attempt,
        baseMs: DEFAULT_NAS_RECOVERY_BASE_MS,
        maxMs: DEFAULT_NAS_RECOVERY_MAX_MS,
        rng: () => 0.999
      });
      expect(ms).toBeGreaterThanOrEqual(0);
      expect(ms).toBeLessThanOrEqual(DEFAULT_NAS_RECOVERY_MAX_MS);
    }
  });
});
