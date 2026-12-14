/**
 * IR21 – Retry / backoff helpers for global NAS failures vs per-image failures.
 */

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  attempt: number;
  /** Injectable RNG in [0,1) for jitter */
  rng?: () => number;
}

/** Exponential backoff with full jitter */
export const computeBackoffMs = (options: BackoffOptions): number => {
  const base = options.baseMs ?? 1000;
  const max = options.maxMs ?? 60_000;
  const exp = Math.min(max, base * 2 ** Math.max(0, options.attempt));
  const rng = options.rng ?? Math.random;
  return Math.floor(rng() * exp);
};

export const DEFAULT_IMAGE_RETRY_BUDGET = 3;
export const DEFAULT_GLOBAL_FAILURE_BUDGET = 5;

/** IR37 – health-check backoff when the global NAS failure budget is exhausted */
export const DEFAULT_NAS_RECOVERY_BASE_MS = 5_000;
export const DEFAULT_NAS_RECOVERY_MAX_MS = 5 * 60_000;

/** IR38 – catalog retry when startup found no usable catalog */
export const DEFAULT_EMPTY_CATALOG_RETRY_MS = 60_000;
