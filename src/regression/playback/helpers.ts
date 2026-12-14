/**
 * helpers.ts
 *
 * Shared harness for playback/persistence regression tests.
 * Synthetic data only; mocks node:fs so the tracker never touches the disk.
 */

import type { ModuleConfig, PhotoItem } from '../../types';
import { makeConfig } from '../../test-utils/config';

export const makePhotoItem = (
  id: number,
  overrides: Partial<PhotoItem> = {}
): PhotoItem => ({
  path: overrides.path ?? `SYN_${String(id).padStart(6, '0')}.jpg`,
  url: overrides.url ?? `https://nas.invalid/entry.cgi?id=${id}&_sid=synthetic`,
  created: overrides.created ?? 1_700_000_000_000 + id * 60_000,
  modified: overrides.modified ?? 1_700_000_000_000 + id * 60_000,
  synologyId: overrides.synologyId ?? id,
  spaceId: overrides.spaceId ?? 0,
  ...overrides
});

export const makePhotoItems = (
  count: number,
  startId = 1,
  filename?: (id: number) => string
): PhotoItem[] => {
  const items: PhotoItem[] = [];
  for (let index = 0; index < count; index++) {
    const id = startId + index;
    items.push(
      makePhotoItem(id, filename ? { path: filename(id) } : undefined)
    );
  }
  return items;
};

/**
 * In-memory stand-in for filesShownTracker.txt. Assign as the implementation
 * of the relevant node:fs methods after jest.mock('node:fs').
 */
export class MemoryTrackerFs {
  content = '';

  existsSync = jest.fn((filePath: string): boolean => {
    void filePath;
    return this.content !== '' || this.createdEmpty;
  });

  createdEmpty = false;

  readFileSync = jest.fn((): string => this.content);

  appendFileSync = jest.fn((_filePath: string, data: string | Buffer): void => {
    this.content += String(data);
  });

  writeFileSync = jest.fn((_filePath: string, data: string | Buffer): void => {
    this.content = String(data);
    this.createdEmpty = true;
  });

  mkdirSync = jest.fn((): void => undefined);

  /** Lines currently in the tracker (non-empty) */
  lines(): string[] {
    return this.content.split(/\r?\n/u).filter((line) => line.trim() !== '');
  }

  reset(): void {
    this.content = '';
    this.createdEmpty = false;
    this.existsSync.mockClear();
    this.readFileSync.mockClear();
    this.appendFileSync.mockClear();
    this.writeFileSync.mockClear();
    this.mkdirSync.mockClear();
  }
}

export const playbackConfig = (
  overrides: Partial<ModuleConfig> = {}
): ModuleConfig =>
  makeConfig({
    showAllImagesBeforeRestart: true,
    randomizeImageOrder: false,
    synologyMaxPhotos: 3000,
    slideshowSpeed: 60_000,
    enableImageCache: false,
    enableMemoryMonitor: false,
    ...overrides
  });
