/**
 * IR31 – Source/config fingerprint (no credentials).
 * Distinct from catalog content fingerprint.
 */

import { createHash } from 'node:crypto';
import type { ModuleConfig } from '../../types';
import { sourceNamespace } from './photoKey';

export const computeSourceFingerprint = (
  config: Pick<
    ModuleConfig,
    | 'synologyUrl'
    | 'identifier'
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
  hash.update('|');
  hash.update(config.identifier || '');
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
  // Shared album presence only – never the token value
  hash.update('|share:');
  hash.update(config.synologyShareToken ? '1' : '0');
  return hash.digest('hex').slice(0, 16);
};
