/**
 * Unified data-directory resolver for the rollup-bundled node_helper.
 *
 * At runtime __dirname is the module root (e.g.
 * /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow). Defaults therefore use
 * __dirname directly – never __dirname/../.. (that lands in the MagicMirror
 * root and is the F09 bug).
 *
 * IR35 / IR47 – when an instanceKey is provided, state/catalog/journal always
 * live under <data>/instances/<instanceKey>/. Legacy flat files are not
 * selected automatically; copy them once via migrateLegacyFlatDataOnce.
 * Image cache paths are unchanged (thumbnail_<id>_<space>).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import Log from '../Logger';

export interface DataPaths {
  moduleRoot: string;
  /** MagicMirror install root (moduleRoot/../..) – used only for legacy tracker paths */
  mmRoot: string;
  dataDir: string;
  catalogFile: string;
  playbackStateFile: string;
  playbackJournalFile: string;
  /** Legacy tracker candidates (never deleted automatically) */
  legacyTrackers: string[];
}

export interface ResolveDataPathsOptions {
  /** Per-module-instance + source key (IR35 / IR47). Always isolates, including DATA_DIR. */
  instanceKey?: string;
}

const LEGACY_FLAT_FILES = [
  'catalog.json',
  'playback-state.json',
  'playback-journal.log'
] as const;

const LEGACY_FLAT_MIGRATION_MARKER = 'legacy-flat-data.migrated';

const defaultModuleRoot = (): string => {
  // In the rollup bundle this is the module root. In Jest it is src/backend/playback
  // → walk up to the package root when that looks wrong.
  const here = __dirname;
  if (path.basename(here) === 'playback') {
    return path.resolve(here, '..', '..', '..');
  }
  return here;
};

/** Base directory before instance isolation (flat data/ or explicit DATA_DIR). */
export const legacyFlatDataDir = (
  moduleRoot: string,
  dataDirOverride?: string
): string => {
  if (!dataDirOverride) return path.join(moduleRoot, 'data');
  return path.isAbsolute(dataDirOverride)
    ? dataDirOverride
    : path.join(moduleRoot, dataDirOverride);
};

export const resolveDataPaths = (
  moduleRoot = defaultModuleRoot(),
  dataDirOverride?: string,
  options: ResolveDataPathsOptions = {}
): DataPaths => {
  const flatDataDir = legacyFlatDataDir(moduleRoot, dataDirOverride);
  // IR47 – instanceKey always gets its own directory, even when legacy flat
  // files exist and even when DATA_DIR is set. Image cache is not under data/.
  const dataDir = options.instanceKey
    ? path.join(flatDataDir, 'instances', options.instanceKey)
    : flatDataDir;

  const magicMirrorRoot = path.resolve(moduleRoot, '..', '..');

  return {
    moduleRoot,
    mmRoot: magicMirrorRoot,
    dataDir,
    catalogFile: path.join(dataDir, 'catalog.json'),
    playbackStateFile: path.join(dataDir, 'playback-state.json'),
    playbackJournalFile: path.join(dataDir, 'playback-journal.log'),
    legacyTrackers: [
      path.join(magicMirrorRoot, 'filesShownTracker.txt'),
      path.join(moduleRoot, 'filesShownTracker.txt')
    ]
  };
};

/**
 * IR47 – one-time copy of flat catalog/state/journal into the instance directory.
 * Does nothing unless called. Writes a marker so a later run does not merge again.
 * Does not delete the flat originals and does not touch img_cache.
 */
export const migrateLegacyFlatDataOnce = (
  dataDirOverride: string | undefined,
  instanceKey: string,
  moduleRoot = defaultModuleRoot()
): boolean => {
  const isolated = resolveDataPaths(moduleRoot, dataDirOverride, {
    instanceKey
  });
  const flat = legacyFlatDataDir(moduleRoot, dataDirOverride);
  if (path.resolve(flat) === path.resolve(isolated.dataDir)) return false;
  const marker = path.join(isolated.dataDir, LEGACY_FLAT_MIGRATION_MARKER);
  if (fs.existsSync(marker)) return false;
  fs.mkdirSync(isolated.dataDir, { recursive: true });
  let copied = false;
  for (const name of LEGACY_FLAT_FILES) {
    const src = path.join(flat, name);
    const dest = path.join(isolated.dataDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
      copied = true;
    }
  }
  fs.writeFileSync(marker, `${new Date().toISOString()}\n`, 'utf8');
  return copied;
};

export const ensureDataDir = (paths: DataPaths): void => {
  fs.mkdirSync(paths.dataDir, { recursive: true });
  Log.debug(`Data directory ready: ${paths.dataDir}`);
};

export interface WriteJsonAtomicOptions {
  /** When false, skip copying the previous file to `.bak` (IR19 – reduce SD wear) */
  keepBackup?: boolean;
  /**
   * Best-effort directory fsync after rename (Linux durability, IR45).
   * No-op / ignored when unsupported (e.g. Windows).
   */
  syncDirectory?: boolean;
}

/**
 * Atomic JSON write: write tmp → fsync → rename.
 * Optional `.bak` of the previous file (default true for safety on rare snapshots).
 *
 * Crash claims (IR45): at-least-once durability after journal/state fsync + rename.
 * Directory fsync is best-effort on Linux; Windows may not durably order directory
 * entries the same way – do not claim exactly-once or power-loss proof on NTFS.
 */
export const writeJsonAtomic = async (
  filePath: string,
  value: unknown,
  options: WriteJsonAtomicOptions = {}
): Promise<void> => {
  const keepBackup = options.keepBackup !== false;
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  const bak = `${filePath}.bak`;
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  const handle = await fs.promises.open(tmp, 'w');
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (keepBackup) {
    try {
      if (fs.existsSync(filePath)) {
        await fs.promises.copyFile(filePath, bak);
      }
    } catch {
      // Best-effort backup
    }
  }
  await fs.promises.rename(tmp, filePath);
  if (options.syncDirectory !== false && process.platform !== 'win32') {
    try {
      const dirHandle = await fs.promises.open(dir, 'r');
      try {
        await dirHandle.sync();
      } finally {
        await dirHandle.close();
      }
    } catch {
      // Directory fsync not supported on all FS types
    }
  }
};

export const readJsonFile = async <T>(filePath: string): Promise<T | null> => {
  try {
    const raw = await fs.promises.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') return null;
    // Try backup
    try {
      const raw = await fs.promises.readFile(`${filePath}.bak`, 'utf8');
      Log.warn(`Primary state unreadable, restored from backup: ${filePath}`);
      return JSON.parse(raw) as T;
    } catch {
      throw error;
    }
  }
};
