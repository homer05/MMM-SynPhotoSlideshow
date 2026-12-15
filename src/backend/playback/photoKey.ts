/**
 * Photo identity helpers.
 */

import { createHash } from 'node:crypto';
import type { PhotoKey } from './types';

/** Hash of the NAS base URL (or share token namespace) – stable across sessions */
export const sourceNamespace = (synologyUrl: string): string => {
  const normalized = synologyUrl.trim().replace(/\/+$/u, '').toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
};

export const makePhotoKey = (
  sourceNs: string,
  spaceId: number | null | undefined,
  synologyId: number
): PhotoKey => `${sourceNs}:${spaceId ?? 0}:${synologyId}`;

export const parsePhotoKey = (
  key: PhotoKey
): { sourceNs: string; spaceId: number; synologyId: number } | null => {
  const parts = key.split(':');
  if (parts.length !== 3) return null;
  const spaceId = Number(parts[1]);
  const synologyId = Number(parts[2]);
  if (!Number.isFinite(spaceId) || !Number.isFinite(synologyId)) return null;
  return { sourceNs: parts[0], spaceId, synologyId };
};

/** Cache key format preserved for the existing 22 GB production cache */
export const cacheKeyThumbnail = (
  synologyId: number,
  spaceId: number | null | undefined
): string => `thumbnail_${synologyId}_${spaceId ?? 0}`;

export const cacheKeyOriginal = (
  synologyId: number,
  spaceId: number | null | undefined
): string => `original_${synologyId}_${spaceId ?? 0}`;
