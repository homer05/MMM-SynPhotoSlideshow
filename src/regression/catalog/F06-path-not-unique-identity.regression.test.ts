/**
 * @jest-environment node
 *
 * F06 – Filename/path is not a unique identity; PhotoKey = ns:space:id.
 * Fixed in Gate 2 via makePhotoKey.
 */

import { makePhotoKey, sourceNamespace } from '../../backend/playback/photoKey';

describe('[F06] photo identity (fixed)', () => {
  test('[FIXED][F06] same filename different synology ids yield distinct keys', () => {
    const ns = sourceNamespace('http://nas.example:5000');
    expect(makePhotoKey(ns, 0, 1)).not.toBe(makePhotoKey(ns, 0, 2));
  });

  test('[FIXED][F06] same id different space ids yield distinct keys', () => {
    const ns = sourceNamespace('http://nas.example:5000');
    expect(makePhotoKey(ns, 0, 42)).not.toBe(makePhotoKey(ns, 1, 42));
  });

  test('[FIXED][F06] different NAS hosts yield distinct namespaces', () => {
    expect(sourceNamespace('http://nas-a:5000')).not.toBe(
      sourceNamespace('http://nas-b:5000')
    );
  });
});
