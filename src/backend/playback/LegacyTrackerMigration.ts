/**
 * Legacy filesShownTracker.txt migration (IR06).
 *
 * Default: back up trackers, do NOT import displayed state, start a fresh cycle.
 * Optional import only when PLAYBACK_IMPORT_LEGACY_TRACKER=true and every line
 * maps uniquely to a catalog PhotoKey.
 */

import * as fs from 'node:fs';
import Log from '../Logger';
import type { CatalogSnapshot, PhotoKey } from './types';
import type PlaybackStateStore from './PlaybackStateStore';

export interface MigrationResult {
  backedUp: string[];
  importedKeys: PhotoKey[];
  skippedLines: number;
  mode: 'fresh-cycle' | 'imported';
}

const parseLine = (line: string): { id?: number; path: string } | null => {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('|');
  if (parts.length > 1) {
    const id = Number(parts[0]);
    return {
      id: Number.isFinite(id) ? id : undefined,
      path: parts.slice(1).join('|')
    };
  }
  return { path: parts[0] };
};

export const migrateLegacyTrackers = (
  store: PlaybackStateStore,
  catalog: CatalogSnapshot,
  options: { importLegacy?: boolean } = {}
): MigrationResult => {
  const backedUp = store.backupLegacyTrackers();
  const importLegacy = options.importLegacy === true;

  if (!importLegacy) {
    Log.info(
      '[MIGRATION] Legacy trackers backed up; starting a fresh playback cycle (no displayed import)'
    );
    return { backedUp, importedKeys: [], skippedLines: 0, mode: 'fresh-cycle' };
  }

  const byId = new Map<number, PhotoKey>();
  const byName = new Map<string, PhotoKey[]>();
  for (const entry of catalog.entries) {
    byId.set(entry.synologyId, entry.key);
    const list = byName.get(entry.filename) ?? [];
    list.push(entry.key);
    byName.set(entry.filename, list);
  }

  const imported = new Set<PhotoKey>();
  let skipped = 0;

  for (const tracker of store.dataPaths.legacyTrackers) {
    if (!fs.existsSync(tracker)) continue;
    let content: string;
    try {
      content = fs.readFileSync(tracker, 'utf8');
    } catch {
      continue;
    }
    for (const line of content.split(/\r?\n/u)) {
      const parsed = parseLine(line);
      if (!parsed) continue;
      if (parsed.id !== undefined && byId.has(parsed.id)) {
        imported.add(byId.get(parsed.id)!);
        continue;
      }
      const matches = byName.get(parsed.path) ?? [];
      if (matches.length === 1) {
        imported.add(matches[0]);
      } else {
        skipped += 1;
      }
    }
  }

  Log.info(
    `[MIGRATION] Imported ${imported.size} legacy keys; skipped ${skipped} ambiguous/unknown lines`
  );
  return {
    backedUp,
    importedKeys: [...imported],
    skippedLines: skipped,
    mode: 'imported'
  };
};
