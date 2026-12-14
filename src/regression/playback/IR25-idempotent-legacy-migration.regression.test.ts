/**
 * @jest-environment node
 *
 * IR25 – Legacy tracker backup must be idempotent (one marker, no backup spam).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import { migrateLegacyTrackers } from '../../backend/playback/LegacyTrackerMigration';
import type { CatalogSnapshot } from '../../backend/playback/types';

jest.mock('../../backend/Logger');

describe('[IR25] idempotent legacy migration', () => {
  let dir: string;
  let moduleRoot: string;
  let mmRoot: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir25-'));
    mmRoot = path.join(dir, 'MagicMirror');
    moduleRoot = path.join(mmRoot, 'modules', 'MMM-SynPhotoSlideshow');
    fs.mkdirSync(moduleRoot, { recursive: true });
    fs.writeFileSync(
      path.join(mmRoot, 'filesShownTracker.txt'),
      '1|a.jpg\n',
      'utf8'
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR25] second migrate does not create another backup', () => {
    const dataDir = path.join(moduleRoot, 'data');
    const store = new PlaybackStateStore(moduleRoot, dataDir);
    const empty: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: '',
      scannedAt: 0,
      sourceNs: '',
      entries: [],
      stats: []
    };

    const first = migrateLegacyTrackers(store, empty, { importLegacy: false });
    expect(first.backedUp.length).toBe(1);

    const second = migrateLegacyTrackers(store, empty, { importLegacy: false });
    expect(second.backedUp.length).toBe(0);

    const backups = fs
      .readdirSync(mmRoot)
      .filter((name) => name.startsWith('filesShownTracker.txt.bak'));
    expect(backups).toHaveLength(1);
  });
});
