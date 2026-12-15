/**
 * @jest-environment node
 *
 * IR07 – crash recovery / journal fault injection for PlaybackStateStore.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import PlaybackStateStore from './PlaybackStateStore';
import { emptyState } from './PlaybackEngine';

jest.mock('../Logger');

describe('PlaybackStateStore crash recovery', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('skips corrupt trailing journal line and keeps prior ACKs', async () => {
    const store = new PlaybackStateStore(dir, dir);
    const state = emptyState('fp');
    state.displayed = ['ns:0:1'];
    state.pending = ['ns:0:2', 'ns:0:3'];
    await store.commitAck(state, 't1', 'ns:0:1');

    fs.appendFileSync(store.journalPath, '{not-json\n', 'utf8');

    const loaded = await store.load();
    expect(loaded?.displayed).toContain('ns:0:1');
  });

  test('idempotent replay: duplicate ACK lines do not double-count', async () => {
    const store = new PlaybackStateStore(dir, dir);
    const state = emptyState('fp');
    state.displayed = [];
    state.pending = ['ns:0:1', 'ns:0:2'];
    await store.save(state);
    await store.appendJournal({ kind: 'ack', token: 'a', key: 'ns:0:1' });
    await store.appendJournal({ kind: 'ack', token: 'a', key: 'ns:0:1' });

    const loaded = await store.load();
    expect(loaded?.displayed.filter((k) => k === 'ns:0:1')).toHaveLength(1);
  });
});
