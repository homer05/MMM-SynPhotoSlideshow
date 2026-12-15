/**
 * helpers.ts
 *
 * Shared harness for the frontend/diagnostics regression tests (Agent C).
 * Synthetic data only; nothing here touches the network or the repository.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ModuleController from '../../frontend/ModuleController';
import { makeConfig } from '../../test-utils/config';
import type { ImageInfo, ModuleConfig } from '../../types';

export interface FrontendCallbacks {
  sendSocketNotification: jest.Mock;
  sendNotification: jest.Mock;
  translate: jest.Mock;
}

export interface FrontendLog {
  info: jest.Mock;
  log: jest.Mock;
  debug: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
}

export interface FrontendHarness {
  controller: ModuleController;
  callbacks: FrontendCallbacks;
  log: FrontendLog;
}

export const IDENTIFIER = 'module_0_MMM-SynPhotoSlideshow';

export const makeFrontendLog = (): FrontendLog => ({
  info: jest.fn(),
  log: jest.fn(),
  debug: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
});

/** Real ModuleController (and real frontend helpers) with recording callbacks */
export const createFrontend = (
  overrides: Partial<ModuleConfig> = {}
): FrontendHarness => {
  // jsdom does not provide CSS.supports; ImageHandler needs it at construction
  if (typeof (globalThis as unknown as { CSS?: unknown }).CSS === 'undefined') {
    (
      globalThis as unknown as {
        CSS: { supports: (..._args: string[]) => boolean };
      }
    ).CSS = {
      supports: () => false
    };
  }

  const callbacks: FrontendCallbacks = {
    sendSocketNotification: jest.fn(),
    sendNotification: jest.fn(),
    translate: jest.fn((key: string) => key)
  };
  const log = makeFrontendLog();
  const moment = jest.fn(() => ({ format: () => '01.01.2024' }));
  const exif = { getData: jest.fn(), getTag: jest.fn(() => null) };
  const controller = new ModuleController(
    makeConfig({ identifier: IDENTIFIER, ...overrides }),
    IDENTIFIER,
    callbacks,
    log,
    moment,
    exif
  );
  controller.start();
  return { controller, callbacks, log };
};

/** Synthetic base64 image payload (not a real image) */
export const syntheticDataUrl = (repeat = 2000): string =>
  `data:image/jpeg;base64,${'U1lOVEhFVElD'.repeat(repeat)}`;

export const makeImageInfo = (
  overrides: Partial<ImageInfo> = {}
): ImageInfo => ({
  identifier: IDENTIFIER,
  path: 'synthetic_photo_0001.jpg',
  data: syntheticDataUrl(),
  index: 1,
  total: 10,
  ...overrides
});

/** Names of all socket notifications sent so far */
export const sentNames = (mock: jest.Mock): string[] =>
  mock.mock.calls.map((call) => call[0] as string);

export const callsOf = (mock: jest.Mock, notification: string): unknown[][] =>
  mock.mock.calls.filter((call) => call[0] === notification);

export interface ImageCapture {
  images: HTMLImageElement[];
  restore: () => void;
}

/**
 * Replaces the global Image constructor so every created image can be
 * inspected and its onload/onerror handlers triggered manually (jsdom never
 * loads images by itself).
 */
export const captureImages = (): ImageCapture => {
  const images: HTMLImageElement[] = [];
  const OriginalImage = globalThis.Image;
  class RecordingImage extends OriginalImage {
    constructor(width?: number, height?: number) {
      super(width, height);
      images.push(this);
    }
  }
  globalThis.Image = RecordingImage as typeof Image;
  return {
    images,
    restore: () => {
      globalThis.Image = OriginalImage;
    }
  };
};

export const fireLoad = (image: HTMLImageElement): void => {
  (image.onload as (ev: Event) => void)(new Event('load'));
};

export const fireError = (image: HTMLImageElement): void => {
  (image.onerror as (ev: Event) => void)(new Event('error'));
};

export interface RecordingProxy {
  target: Record<string, jest.Mock>;
  calls: { method: string; args: unknown[] }[];
}

/**
 * Object whose every property is an on-demand jest.fn that records its calls.
 * Used as a stand-in controller so that methods added by a future fix are
 * observable without knowing their names.
 */
export const createRecordingProxy = (): RecordingProxy => {
  const calls: { method: string; args: unknown[] }[] = [];
  const fns = new Map<string, jest.Mock>();
  const target = new Proxy({} as Record<string, jest.Mock>, {
    get(_obj, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (!fns.has(prop)) {
        fns.set(
          prop,
          jest.fn((...args: unknown[]) => {
            calls.push({ method: prop, args });
            return undefined;
          })
        );
      }
      return fns.get(prop);
    }
  });
  return { target, calls };
};

export const makeTempDir = (prefix: string): string =>
  fs.mkdtempSync(path.join(os.tmpdir(), `synphoto-${prefix}-`));

export const removeTempDir = (dir: string): void => {
  fs.rmSync(dir, { recursive: true, force: true });
};

/** Polls (real timers) until the predicate is true or the timeout elapses */
export const waitFor = async (
  predicate: () => boolean,
  timeoutMs = 2000
): Promise<void> => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor: timeout');
    }
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), 5);
    });
  }
};

/** Minimal .gitignore matcher (globs, '**', anchoring, dir-only, negation) */
export const isGitIgnored = (gitignore: string, file: string): boolean => {
  let ignored = false;
  for (const rawLine of gitignore.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    let pattern = negate ? line.slice(1) : line;
    const dirOnly = pattern.endsWith('/');
    if (dirOnly) pattern = pattern.slice(0, -1);
    const anchored = pattern.includes('/') && !pattern.startsWith('**/');
    pattern = pattern.replace(/^\//u, '');
    const body = pattern
      .split(/(?<token>\*\*\/?|\*|\?)/u)
      .map((part) => {
        if (part === '**/' || part === '**') return '.*';
        if (part === '*') return '[^/]*';
        if (part === '?') return '[^/]';
        return part.replace(/[.+^${}()|[\]\\]/gu, '\\$&');
      })
      .join('');
    const prefix = anchored ? '^' : '^(?:.*/)?';
    const suffix = dirOnly ? '/.*$' : '(?:/.*)?$';
    if (new RegExp(`${prefix}${body}${suffix}`, 'u').test(file)) {
      ignored = !negate;
    }
  }
  return ignored;
};
