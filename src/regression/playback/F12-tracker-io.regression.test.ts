/**
 * @jest-environment node
 *
 * F12 – ACK journal append-only; atomic snapshot.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackStateStore from '../../backend/playback/PlaybackStateStore';
import { emptyState } from '../../backend/playback/PlaybackEngine';

jest.mock('../../backend/Logger');

describe('[F12] tracker IO (fixed)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('[FIXED][F12] commitAck appends journal and writes atomic snapshot', async () => {
    const store = new PlaybackStateStore(dir, dir);
    const state = emptyState('fp');
    state.displayed = ['ns:0:1'];
    state.pending = ['ns:0:2'];
    await store.commitAck(state, 'tok', 'ns:0:1');
    const journal = await store.readJournal();
    expect(journal.some((e) => e.kind === 'ack' && e.token === 'tok')).toBe(
      true
    );
    const loaded = await store.load();
    expect(loaded?.displayed).toContain('ns:0:1');
  });
});
