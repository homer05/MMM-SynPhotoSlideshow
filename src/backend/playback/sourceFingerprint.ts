/**
 * IR31 / IR35 – Source/config fingerprint (no credentials).
 * Distinct from catalog content fingerprint.
 *
 * Includes NAS host, account identity (hashed), filters, share-album identity
 * (hashed token), storage-space hints, and module identifier so different
 * accounts / instances never share playback or catalog state.
 */

import { createHash } from 'node:crypto';
import type { ModuleConfig } from '../../types';
import { sourceNamespace } from './photoKey';

const shortHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 12);

export const computeSourceFingerprint = (
  config: Pick<
    ModuleConfig,
    | 'synologyUrl'
    | 'identifier'
    | 'synologyAccount'
    | 'synologyPersonIds'
    | 'synologyConceptIds'
    | 'synologyGeocodingIds'
    | 'synologyAlbumName'
    | 'synologyTagNames'
    | 'synologyShareToken'
  >
): string => {
  const hash = createHash('sha256');
  hash.update(sourceNamespace(config.synologyUrl || ''));
  hash.update('|id:');
  hash.update(config.identifier || '');
  // Account identity without storing credentials (IR35)
  hash.update('|acct:');
  hash.update(
    config.synologyAccount
      ? shortHash(config.synologyAccount.trim().toLowerCase())
      : ''
  );
  hash.update('|persons:');
  hash.update(
    [...(config.synologyPersonIds || [])].sort((a, b) => a - b).join(',')
  );
  hash.update('|concepts:');
  hash.update(
    [...(config.synologyConceptIds || [])].sort((a, b) => a - b).join(',')
  );
  hash.update('|geo:');
  hash.update(
    [...(config.synologyGeocodingIds || [])].sort((a, b) => a - b).join(',')
  );
  hash.update('|album:');
  hash.update(config.synologyAlbumName || '');
  hash.update('|tags:');
  hash.update([...(config.synologyTagNames || [])].sort().join(','));
  // Distinct shared albums via token hash – never the raw token (IR35)
  hash.update('|share:');
  hash.update(
    config.synologyShareToken ? shortHash(config.synologyShareToken) : '0'
  );
  return hash.digest('hex').slice(0, 16);
};

/** Safe directory segment for per-instance data isolation (IR35). */
export const instanceDataKey = (
  identifier: string,
  sourceFingerprint: string
): string => {
  const safeId = (identifier || 'default')
    .replace(/[^a-zA-Z0-9._-]+/gu, '_')
    .slice(0, 48);
  return `${safeId}_${sourceFingerprint.slice(0, 8)}`;
};
