/**
 * Unified data-directory resolver for the rollup-bundled node_helper.
 *
 * At runtime __dirname is the module root (e.g.
 * /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow). Defaults therefore use
 * __dirname directly – never __dirname/../.. (that lands in the MagicMirror
 * root and is the F09 bug).
 *
 * IR35 – when an instanceKey is provided and no legacy flat data files exist,
 * state/catalog/journal live under data/instances/<instanceKey>/. Image cache
 * paths are unchanged (cache keys remain thumbnail_<id>_<space>).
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
  /** Per-module-instance + source key (IR35). Ignored when dataDirOverride is set. */
  instanceKey?: string;
}

const defaultModuleRoot = (): string => {
  // In the rollup bundle this is the module root. In Jest it is src/backend/playback
  // → walk up to the package root when that looks wrong.
  const here = __dirname;
  if (path.basename(here) === 'playback') {
    return path.resolve(here, '..', '..', '..');
  }
  return here;
};

const hasLegacyFlatData = (flatDataDir: string): boolean => {
  try {
    return (
      fs.existsSync(path.join(flatDataDir, 'catalog.json')) ||
      fs.existsSync(path.join(flatDataDir, 'playback-state.json')) ||
      fs.existsSync(path.join(flatDataDir, 'playback-journal.log'))
    );
  } catch {
    return false;
  }
};

export const resolveDataPaths = (
  moduleRoot = defaultModuleRoot(),
  dataDirOverride?: string,
  options: ResolveDataPathsOptions = {}
): DataPaths => {
  const flatDataDir = path.join(moduleRoot, 'data');
  let dataDir = flatDataDir;

  if (dataDirOverride) {
    dataDir = path.isAbsolute(dataDirOverride)
      ? dataDirOverride
      : path.join(moduleRoot, dataDirOverride);
  } else if (options.instanceKey) {
    // Preserve existing single-NAS installs that already wrote flat data/ (IR35)
    if (hasLegacyFlatData(flatDataDir)) {
      dataDir = flatDataDir;
    } else {
      dataDir = path.join(flatDataDir, 'instances', options.instanceKey);
    }
  }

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
