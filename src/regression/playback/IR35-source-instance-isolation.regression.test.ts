/**
 * @jest-environment node
 *
 * IR35 – Account / share / instance isolation for source fingerprint + data paths.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveDataPaths } from '../../backend/playback/DataDirectory';
import {
  computeSourceFingerprint,
  instanceDataKey
} from '../../backend/playback/sourceFingerprint';
import CatalogStore from '../../backend/catalog/CatalogStore';
import type { ModuleConfig } from '../../types';

const base = (
  overrides: Partial<ModuleConfig> = {}
): Pick<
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
> => ({
  synologyUrl: 'https://nas.example.test',
  identifier: 'MMM-SynPhotoSlideshow',
  synologyAccount: 'alice',
  synologyPersonIds: [1, 2],
  synologyConceptIds: [],
  synologyGeocodingIds: [],
  synologyAlbumName: '',
  synologyTagNames: [],
  synologyShareToken: '',
  ...overrides
});

describe('[IR35] source and instance isolation', () => {
  test('[FIXED][IR35] different accounts yield different fingerprints', () => {
    const a = computeSourceFingerprint(base({ synologyAccount: 'alice' }));
    const b = computeSourceFingerprint(base({ synologyAccount: 'bob' }));
    expect(a).not.toBe(b);
  });

  test('[FIXED][IR35] different share tokens yield different fingerprints', () => {
    const a = computeSourceFingerprint(
      base({ synologyShareToken: 'token-album-1' })
    );
    const b = computeSourceFingerprint(
      base({ synologyShareToken: 'token-album-2' })
    );
    expect(a).not.toBe(b);
  });

  test('[FIXED][IR35] instance paths isolate when no legacy flat data', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ir35-'));
    try {
      const key = instanceDataKey('inst-a', 'abcd1234ffffeeee');
      const paths = resolveDataPaths(root, undefined, { instanceKey: key });
      expect(paths.dataDir).toContain(path.join('instances', key));
      expect(paths.catalogFile).toBe(path.join(paths.dataDir, 'catalog.json'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('[FIXED][IR47] legacy flat data does not collapse distinct instance keys', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ir35-legacy-'));
    try {
      const flat = path.join(root, 'data');
      fs.mkdirSync(flat, { recursive: true });
      fs.writeFileSync(path.join(flat, 'catalog.json'), '{}');
      const key = instanceDataKey('inst-a', 'abcd1234ffffeeee');
      const paths = resolveDataPaths(root, undefined, { instanceKey: key });
      expect(paths.dataDir).not.toBe(flat);
      expect(paths.dataDir).toContain(path.join('instances', key));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('[FIXED][IR35] offline catalog rejected on source mismatch', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ir35-cat-'));
    try {
      const store = new CatalogStore(root, path.join(root, 'data'));
      await store.save({
        schemaVersion: 1,
        fingerprint: 'content',
        scannedAt: 1,
        sourceNs: 'ns',
        entries: [],
        stats: [],
        sourceFingerprint: 'source-A'
      });
      const rejected = await store.load('source-B');
      expect(rejected).toBeNull();
      const accepted = await store.load('source-A');
      expect(accepted?.sourceFingerprint).toBe('source-A');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
