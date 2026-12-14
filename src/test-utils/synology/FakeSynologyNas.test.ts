/**
 * @jest-environment node
 *
 * Self-test of the FakeSynologyNas test double.
 */

import {
  apiError,
  FakeSynologyNas,
  listAt,
  networkError,
  SYNOLOGY_ERROR
} from './FakeSynologyNas';
import {
  createRng,
  makeLargeCatalog,
  makePhotos,
  newestFirst
} from './syntheticPhotos';

interface ListData {
  success: boolean;
  data?: { list: { id: number }[]; sid?: string };
  error?: { code: number };
}

const login = async (nas: FakeSynologyNas): Promise<string> => {
  const res = await nas.handle('https://nas.invalid/webapi/auth.cgi', {
    params: { api: 'SYNO.API.Auth', method: 'login' }
  });
  return (res.data as { data: { sid: string } }).data.sid;
};

const list = async (
  nas: FakeSynologyNas,
  params: Record<string, unknown>
): Promise<ListData> =>
  (
    await nas.handle('https://nas.invalid/webapi/entry.cgi', {
      params: { api: 'SYNO.Foto.Browse.Item', method: 'list', ...params }
    })
  ).data as ListData;

describe('FakeSynologyNas', () => {
  test('pages a person album with offset/limit', async () => {
    const nas = new FakeSynologyNas().addPerson(1, newestFirst(makePhotos(25)));
    const sid = await login(nas);

    const page = await list(nas, {
      person_id: 1,
      offset: 20,
      limit: 10,
      _sid: sid
    });

    expect(page.success).toBe(true);
    expect(page.data?.list.map((p) => p.id)).toEqual([5, 4, 3, 2, 1]);
  });

  test('returns error 120 when limit exceeds maxLimit', async () => {
    const nas = new FakeSynologyNas({ maxLimit: 500 }).addPerson(
      1,
      makePhotos(5)
    );
    const sid = await login(nas);

    const page = await list(nas, {
      person_id: 1,
      offset: 0,
      limit: 501,
      _sid: sid
    });

    expect(page.error?.code).toBe(SYNOLOGY_ERROR.INVALID_PARAMETER);
  });

  test('rejects expired sessions with error 119', async () => {
    const nas = new FakeSynologyNas().addPerson(1, makePhotos(5));
    const sid = await login(nas);
    nas.expireAllSessions();

    const page = await list(nas, {
      person_id: 1,
      offset: 0,
      limit: 5,
      _sid: sid
    });

    expect(page.error?.code).toBe(SYNOLOGY_ERROR.SID_NOT_FOUND);
  });

  test('applies fault rules a limited number of times', async () => {
    const nas = new FakeSynologyNas()
      .addPerson(1, makePhotos(5))
      .addFault({ name: 'once', match: listAt(1, 0), respond: apiError(117) });
    const sid = await login(nas);

    const first = await list(nas, {
      person_id: 1,
      offset: 0,
      limit: 5,
      _sid: sid
    });
    const second = await list(nas, {
      person_id: 1,
      offset: 0,
      limit: 5,
      _sid: sid
    });

    expect(first.error?.code).toBe(117);
    expect(second.success).toBe(true);
  });

  test('network faults reject', async () => {
    const nas = new FakeSynologyNas()
      .addPerson(1, makePhotos(5))
      .addFault({ name: 'net', match: listAt(1), respond: networkError() });
    const sid = await login(nas);

    await expect(
      list(nas, { person_id: 1, offset: 0, limit: 5, _sid: sid })
    ).rejects.toThrow('socket hang up');
  });

  test('thumbnail with invalid session returns JSON error bytes', async () => {
    const nas = new FakeSynologyNas();
    const res = await nas.handle(
      'https://nas.invalid/webapi/entry.cgi?api=SYNO.Foto.Thumbnail&method=get&id=7&_sid=stale'
    );

    expect(Buffer.isBuffer(res.data)).toBe(true);
    expect(String(res.data)).toContain('"code":119');
  });

  test('synthetic generators are deterministic', () => {
    const a = createRng(7);
    const b = createRng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(makeLargeCatalog(1000, { seed: 1, videoRatio: 0.1 })).toEqual(
      makeLargeCatalog(1000, { seed: 1, videoRatio: 0.1 })
    );
  });
});
