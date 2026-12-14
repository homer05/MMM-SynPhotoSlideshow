/**
 * Persistent catalog snapshot (atomic JSON under the data directory).
 */

import Log from '../Logger';
import {
  ensureDataDir,
  readJsonFile,
  resolveDataPaths,
  writeJsonAtomic,
  type DataPaths
} from '../playback/DataDirectory';
import { CATALOG_SCHEMA, type CatalogSnapshot } from '../playback/types';

export interface CatalogStoreOptions {
  /** IR35 – isolate catalog under data/instances/<key>/ when no legacy flat data */
  instanceKey?: string;
}

export default class CatalogStore {
  private readonly paths: DataPaths;

  constructor(
    moduleRoot?: string,
    dataDirOverride?: string,
    options: CatalogStoreOptions = {}
  ) {
    this.paths = resolveDataPaths(moduleRoot, dataDirOverride, {
      instanceKey: options.instanceKey
    });
  }

  get filePath(): string {
    return this.paths.catalogFile;
  }

  async load(
    expectedSourceFingerprint?: string
  ): Promise<CatalogSnapshot | null> {
    const snap = await readJsonFile<CatalogSnapshot>(this.paths.catalogFile);
    if (!snap) return null;
    if (snap.schemaVersion !== CATALOG_SCHEMA) {
      Log.warn(
        `Catalog schema ${String(snap.schemaVersion)} unsupported; ignoring`
      );
      return null;
    }
    // IR35 / IR47 – require an exact source identity when the caller has one.
    // A catalog with no sourceFingerprint is not a valid offline catalog.
    if (expectedSourceFingerprint) {
      if (
        !snap.sourceFingerprint ||
        snap.sourceFingerprint !== expectedSourceFingerprint
      ) {
        Log.warn(
          'Offline catalog source identity missing or mismatched – ignoring persisted catalog'
        );
        return null;
      }
    }
    return snap;
  }

  async save(snapshot: CatalogSnapshot): Promise<void> {
    ensureDataDir(this.paths);
    await writeJsonAtomic(this.paths.catalogFile, snapshot);
    Log.info(
      `Catalog saved: ${snapshot.entries.length} photos (fp=${snapshot.fingerprint})`
    );
  }
}
