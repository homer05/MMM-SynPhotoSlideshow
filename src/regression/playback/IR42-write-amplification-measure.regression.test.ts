/**
 * @jest-environment node
 *
 * IR42 – measure journal/snapshot write load with productive defaults
 * (snapshotEveryAcks=25, keepStateBackup=true). Not a Raspberry Pi measurement.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir42';

describe('[IR42] write amplification (productive defaults)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir42-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR42] reports cumulative write metrics for 100 ACKs', async () => {
    const n = 100;
    const snap: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'fp',
      scannedAt: 1,
      sourceNs: NS,
      entries: Array.from({ length: n }, (_, i) => ({
        key: makePhotoKey(NS, 0, i + 1),
        synologyId: i + 1,
        spaceId: 0,
        filename: `${i}.jpg`,
        sources: ['p']
      })),
      stats: []
    };

    const store = new PlaybackStateStore(dir, dir, {
      snapshotEveryAcks: 25,
      keepStateBackup: true
    });
    const engine = new PlaybackEngine({ rng: () => 0.3 });
    engine.startNewCycle(snap);
    await store.save(engine.getState());

    let journalBytes = 0;
    let snapshotWrites = 0;
    let backupBytes = 0;
    const started = Date.now();
    const heapBefore = process.memoryUsage().heapUsed;

    while (!engine.isCycleComplete()) {
      const token = `t${engine.getState().displayed.length}`;
      const key = engine.beginDisplay(token)!;
      const state = engine.acknowledge(token)!;
      const beforeMtime = fs.existsSync(store.statePath)
        ? fs.statSync(store.statePath).mtimeMs
        : 0;
      await store.commitAck(state, token, key);
      journalBytes = fs.statSync(store.journalPath).size;
      if (
        fs.existsSync(store.statePath) &&
        fs.statSync(store.statePath).mtimeMs !== beforeMtime
      ) {
        snapshotWrites += 1;
      }
      const bak = `${store.statePath}.bak`;
      if (fs.existsSync(bak)) {
        backupBytes = Math.max(backupBytes, fs.statSync(bak).size);
      }
    }

    const elapsedMs = Date.now() - started;
    const heapDeltaMb = Math.round(
      (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024
    );

    // eslint-disable-next-line no-console -- intentional measurement output
    console.log(
      JSON.stringify({
        platform: 'windows-dev',
        photos: n,
        journalBytes,
        snapshotWrites,
        backupBytesObserved: backupBytes,
        elapsedMs,
        heapDeltaMb,
        note: 'Not a Raspberry Pi measurement; productive defaults snapshotEveryAcks=25 keepStateBackup=true'
      })
    );

    expect(snapshotWrites).toBeLessThan(n);
    expect(journalBytes).toBeGreaterThan(0);
  });
});
