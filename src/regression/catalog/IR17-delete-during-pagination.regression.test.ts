/**
 * @jest-environment node
 *
 * IR17 – Deleting a photo mid-pagination can skip ids under offset paging.
 * Synology does not provide a consistent snapshot; we detect overlapping raw
 * ids as inconsistent and keep the last valid catalog.
 *
 * With reportedTotal, total changes between pages and end coverage mismatches
 * are marked inconsistent (see IR17-total-drift-delete). Without a reported
 * total and without raw-id overlap, Synology’s lack of snapshot isolation can
 * still hide silent skips – documented API limit; controlled rescan retries apply.
 */

import PhotoCatalogService, {
  type CatalogSource,
  type PageFetcher
} from '../../backend/catalog/PhotoCatalogService';
import type {
  CatalogEntry,
  CatalogSnapshot
} from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir17';
const person = (id: number): CatalogSource => ({
  kind: 'person',
  id,
  paramName: 'person_id'
});

const entry = (id: number): CatalogEntry => ({
  key: makePhotoKey(NS, 0, id),
  synologyId: id,
  spaceId: 0,
  filename: `${id}.jpg`,
  sources: ['person:1']
});

describe('[IR17] delete during pagination', () => {
  test('[FIXED][IR17] overlapping raw id after mutation → inconsistent, catalog not replaced', async () => {
    // Page1: 1,2 then mutation shifts so page2 returns 2,3 (overlap on 2)
    let calls = 0;
    const fetch: PageFetcher = async (_s, _offset, limit) => {
      calls += 1;
      if (calls === 1) {
        return {
          kind: 'page',
          rawCount: 2,
          items: [entry(1), entry(2)],
          skipped: 0,
          requestedLimit: limit,
          effectiveLimit: limit,
          rawRecordIds: [1, 2]
        };
      }
      if (calls === 2) {
        return {
          kind: 'page',
          rawCount: 2,
          items: [entry(2), entry(3)],
          skipped: 0,
          requestedLimit: limit,
          effectiveLimit: limit,
          rawRecordIds: [2, 3]
        };
      }
      return { kind: 'end', rawCount: 0 };
    };

    const priorEntries = [1, 2, 3, 4, 5, 6].map(entry);
    let savedFingerprint = 'prior';
    const service = new PhotoCatalogService({
      load: async () => ({
        schemaVersion: 1,
        fingerprint: 'prior',
        scannedAt: 1,
        sourceNs: NS,
        entries: priorEntries,
        stats: []
      }),
      save: async (snap: CatalogSnapshot) => {
        savedFingerprint = snap.fingerprint;
      },
      filePath: ''
    } as never);
    await service.loadActive();

    const result = await service.scan(NS, [person(1)], fetch, {
      pageSize: 2,
      maxInconsistencyRetries: 0
    });
    expect(result.status).toBe('inconsistent');
    expect(service.getActive()?.fingerprint).toBe('prior');
    expect(savedFingerprint).toBe('prior');
  });
});
