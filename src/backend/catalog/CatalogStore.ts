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

export default class CatalogStore {
  private readonly paths: DataPaths;

  constructor(moduleRoot?: string, dataDirOverride?: string) {
    this.paths = resolveDataPaths(moduleRoot, dataDirOverride);
  }

  get filePath(): string {
    return this.paths.catalogFile;
  }

  async load(): Promise<CatalogSnapshot | null> {
    const snap = await readJsonFile<CatalogSnapshot>(this.paths.catalogFile);
    if (!snap) return null;
    if (snap.schemaVersion !== CATALOG_SCHEMA) {
      Log.warn(
        `Catalog schema ${String(snap.schemaVersion)} unsupported; ignoring`
      );
      return null;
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
