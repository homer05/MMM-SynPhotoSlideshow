/**
 * Unified data-directory resolver for the rollup-bundled node_helper.
 *
 * At runtime __dirname is the module root (e.g.
 * /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow). Defaults therefore use
 * __dirname directly – never __dirname/../.. (that lands in the MagicMirror
 * root and is the F09 bug).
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

const defaultModuleRoot = (): string => {
  // In the rollup bundle this is the module root. In Jest it is src/backend/playback
  // → walk up to the package root when that looks wrong.
  const here = __dirname;
  if (path.basename(here) === 'playback') {
    return path.resolve(here, '..', '..', '..');
  }
  return here;
};

export const resolveDataPaths = (
  moduleRoot = defaultModuleRoot(),
  dataDirOverride?: string
): DataPaths => {
  let dataDir = path.join(moduleRoot, 'data');
  if (dataDirOverride) {
    dataDir = path.isAbsolute(dataDirOverride)
      ? dataDirOverride
      : path.join(moduleRoot, dataDirOverride);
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
}

/**
 * Atomic JSON write: write tmp → fsync → rename.
 * Optional `.bak` of the previous file (default true for safety on rare snapshots).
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
