/**
 * @jest-environment node
 *
 * IR19 – ACKs are journal-first; full state snapshots are periodic, not every image.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackEngine from '../../backend/playback/PlaybackEngine';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir19';

describe('[IR19] journal write amplification', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir19-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][IR19] 50 ACKs write far fewer full state snapshots than ACK count', async () => {
    const n = 50;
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
      keepStateBackup: false
    });
    const engine = new PlaybackEngine({ rng: () => 0.3 });
    engine.startNewCycle(snap);
    await store.save(engine.getState());

    let journalBytes = 0;
    let stateWrites = 0;
    const { statePath } = store;
    const beforeSize = fs.existsSync(statePath)
      ? fs.statSync(statePath).size
      : 0;

    while (!engine.isCycleComplete()) {
      const token = `t${engine.getState().displayed.length}`;
      const key = engine.beginDisplay(token)!;
      const state = engine.acknowledge(token)!;
      const beforeMtime = fs.existsSync(statePath)
        ? fs.statSync(statePath).mtimeMs
        : 0;
      await store.commitAck(state, token, key);
      journalBytes = fs.statSync(store.journalPath).size;
      if (
        fs.existsSync(statePath) &&
        fs.statSync(statePath).mtimeMs !== beforeMtime
      ) {
        stateWrites += 1;
      }
    }

    // Final snapshot may add one more write
    expect(stateWrites).toBeLessThan(n);
    expect(stateWrites).toBeLessThanOrEqual(Math.ceil(n / 25) + 2);
    expect(journalBytes).toBeGreaterThan(0);
    expect(fs.existsSync(`${statePath}.bak`)).toBe(false);
    void beforeSize;
  });
});
