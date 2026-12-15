/**
 * @jest-environment node
 *
 * IR47 – instance directories stay separate even when legacy flat data exists,
 * and catalogs without a matching sourceFingerprint are not loaded offline.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  migrateLegacyFlatDataOnce,
  resolveDataPaths
} from '../../backend/playback/DataDirectory';
import {
  computeSourceFingerprint,
  instanceDataKey
} from '../../backend/playback/sourceFingerprint';
import CatalogStore from '../../backend/catalog/CatalogStore';
import type { ModuleConfig } from '../../types';

jest.mock('../../backend/Logger');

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
  synologyPersonIds: [1],
  synologyConceptIds: [],
  synologyGeocodingIds: [],
  synologyAlbumName: '',
  synologyTagNames: [],
  synologyShareToken: '',
  ...overrides
});

describe('[IR47] source and instance isolation', () => {
  test('[FIXED][IR47] two instance keys stay apart when legacy flat files exist', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ir47-leg-'));
    try {
      const flat = path.join(root, 'data');
      fs.mkdirSync(flat, { recursive: true });
      fs.writeFileSync(path.join(flat, 'catalog.json'), '{"schemaVersion":1}');
      fs.writeFileSync(path.join(flat, 'playback-state.json'), '{}');
      const keyA = instanceDataKey('module-a', 'sourceaaaa');
      const keyB = instanceDataKey('module-b', 'sourcebbbb');
      const a = resolveDataPaths(root, undefined, { instanceKey: keyA });
      const b = resolveDataPaths(root, undefined, { instanceKey: keyB });
      expect(a.dataDir).not.toBe(flat);
      expect(b.dataDir).not.toBe(flat);
      expect(a.dataDir).not.toBe(b.dataDir);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('[FIXED][IR47] DATA_DIR still isolates instances and keeps image cache out of data', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ir47-data-'));
    const override = path.join(root, 'custom-data');
    try {
      fs.mkdirSync(override, { recursive: true });
      fs.writeFileSync(path.join(override, 'playback-journal.log'), '');
      const alice = instanceDataKey(
        'mod',
        computeSourceFingerprint(base({ synologyAccount: 'alice' }))
      );
      const bob = instanceDataKey(
        'mod',
        computeSourceFingerprint(base({ synologyAccount: 'bob' }))
      );
      const a = resolveDataPaths(root, override, { instanceKey: alice });
      const b = resolveDataPaths(root, override, { instanceKey: bob });
      expect(a.dataDir.startsWith(override)).toBe(true);
      expect(a.dataDir).not.toBe(b.dataDir);
      expect(a.dataDir).not.toContain('img_cache');
      expect(
        computeSourceFingerprint(base({ synologyAccount: 'alice' }))
      ).not.toBe(computeSourceFingerprint(base({ synologyAccount: 'bob' })));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('[FIXED][IR47] legacy flat data migrates once and is not deleted', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ir47-mig-'));
    try {
      const flat = path.join(root, 'data');
      fs.mkdirSync(flat, { recursive: true });
      fs.writeFileSync(path.join(flat, 'catalog.json'), '{"keep":true}\n');
      const key = instanceDataKey('mod', 'src');
      expect(migrateLegacyFlatDataOnce(undefined, key, root)).toBe(true);
      const dest = resolveDataPaths(root, undefined, { instanceKey: key });
      expect(fs.readFileSync(dest.catalogFile, 'utf8')).toContain('keep');
      expect(fs.existsSync(path.join(flat, 'catalog.json'))).toBe(true);
      expect(migrateLegacyFlatDataOnce(undefined, key, root)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('[FIXED][IR47] catalog load requires a matching sourceFingerprint', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ir47-cat-'));
    const dataDir = path.join(root, 'data');
    try {
      const store = new CatalogStore(root, dataDir);
      await store.save({
        schemaVersion: 1,
        fingerprint: 'content',
        scannedAt: 1,
        sourceNs: 'ns',
        entries: [],
        stats: []
      });
      expect(await store.load('source-A')).toBeNull();

      await store.save({
        schemaVersion: 1,
        fingerprint: 'content',
        scannedAt: 1,
        sourceNs: 'ns',
        entries: [],
        stats: [],
        sourceFingerprint: 'source-A'
      });
      expect(await store.load('source-B')).toBeNull();
      expect((await store.load('source-A'))?.sourceFingerprint).toBe(
        'source-A'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
