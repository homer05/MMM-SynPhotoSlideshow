/**
 * @jest-environment node
 *
 * IR20 – Offline startup must restore the last valid catalog when ensureClient fails.
 */

import PhotoCatalogService from '../../backend/catalog/PhotoCatalogService';
import type { CatalogSnapshot } from '../../backend/playback/types';
import { makePhotoKey } from '../../backend/playback/photoKey';

jest.mock('../../backend/Logger');

const NS = 'ir20';

describe('[IR20] offline catalog restore', () => {
  test('[FIXED][IR20] loadActive returns persisted catalog without a live scan', async () => {
    const prior: CatalogSnapshot = {
      schemaVersion: 1,
      fingerprint: 'offline',
      scannedAt: 1,
      sourceNs: NS,
      entries: [
        {
          key: makePhotoKey(NS, 0, 1),
          synologyId: 1,
          spaceId: 0,
          filename: 'a.jpg',
          sources: ['person:1']
        }
      ],
      stats: []
    };
    const service = new PhotoCatalogService({
      load: async () => prior,
      save: async () => undefined,
      filePath: ''
    } as never);

    const loaded = await service.loadActive();
    expect(loaded?.entries).toHaveLength(1);
    expect(service.getActive()?.fingerprint).toBe('offline');
  });
});
