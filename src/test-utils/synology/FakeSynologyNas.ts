/**
 * FakeSynologyNas.ts
 *
 * In-memory simulation of the Synology Photos Web API subset used by
 * SynologyPhotosClient. Replaces axios.get in tests; never touches a network.
 *
 * Supported:
 * - SYNO.API.Auth login/logout (synthetic session ids)
 * - SYNO.Foto.Browse.Item list with person_id / concept_id / geocoding_id,
 *   offset/limit paging, error 120 when limit > maxLimit, error 119 for
 *   unknown/expired sessions
 * - SYNO.Foto.Thumbnail get and SYNO.Foto.Download (URL query string)
 * - Fault injection rules matched per request
 */

import type { RawSynologyPhoto } from './syntheticPhotos';

export type AlbumKind = 'person_id' | 'concept_id' | 'geocoding_id';

export interface FakeRequest {
  url: string;
  api?: string;
  method?: string;
  params: Record<string, string>;
}

export interface AxiosLikeResponse {
  data: unknown;
  headers?: Record<string, string>;
  status?: number;
}

export interface FaultRule {
  /** Human readable description, used in assertions/debugging */
  name: string;
  match: (request: FakeRequest) => boolean;
  /** How often the rule fires; Infinity = always. Default 1 */
  times?: number;
  /** Return a response, or throw to simulate a transport error */
  respond: (request: FakeRequest) => AxiosLikeResponse;
}

export interface FakeSynologyNasOptions {
  /** Maximum accepted `limit`; larger values return error 120. Default 5000 */
  maxLimit?: number;
}

export const SYNOLOGY_ERROR = {
  UNKNOWN: 100,
  NO_PERMISSION: 105,
  SESSION_TIMEOUT: 106,
  SESSION_INTERRUPTED: 107,
  SID_NOT_FOUND: 119,
  INVALID_PARAMETER: 120,
  AUTH_FAILED: 400,
  NOT_FOUND: 609
} as const;

const albumKey = (kind: AlbumKind, id: number): string => `${kind}:${id}`;

const stripQuotes = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  return value.replace(/^"|"$/gu, '');
};

const toStringRecord = (
  params: Record<string, unknown>
): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) result[key] = String(value);
  }
  return result;
};

export class FakeSynologyNas {
  readonly requests: FakeRequest[] = [];

  readonly loggedOutSessions: string[] = [];

  /** When true, every login fails with error 400 */
  authShouldFail = false;

  maxLimit: number;

  private readonly albums = new Map<string, RawSynologyPhoto[]>();

  private readonly sessions = new Set<string>();

  private readonly faults: (FaultRule & { remaining: number })[] = [];

  private sessionCounter = 0;

  constructor(options: FakeSynologyNasOptions = {}) {
    this.maxLimit = options.maxLimit ?? 5000;
  }

  /** Register an album (person by default); list order is kept as given */
  addAlbum(
    id: number,
    photos: RawSynologyPhoto[],
    kind: AlbumKind = 'person_id'
  ): this {
    this.albums.set(albumKey(kind, id), [...photos]);
    return this;
  }

  addPerson(personId: number, photos: RawSynologyPhoto[]): this {
    return this.addAlbum(personId, photos, 'person_id');
  }

  /** Simulate a newly uploaded photo appearing at the top of an album */
  insertAtFront(
    id: number,
    photo: RawSynologyPhoto,
    kind: AlbumKind = 'person_id'
  ): void {
    this.getAlbum(id, kind).unshift(photo);
  }

  removePhoto(photoId: number): void {
    for (const [key, list] of this.albums) {
      this.albums.set(
        key,
        list.filter((p) => p.id !== photoId)
      );
    }
  }

  getAlbum(id: number, kind: AlbumKind = 'person_id'): RawSynologyPhoto[] {
    const album = this.albums.get(albumKey(kind, id));
    if (!album) throw new Error(`FakeSynologyNas: unknown album ${kind}:${id}`);
    return album;
  }

  addFault(rule: FaultRule): this {
    this.faults.push({ ...rule, remaining: rule.times ?? 1 });
    return this;
  }

  /** Invalidate all sessions (simulates DSM session timeout) */
  expireAllSessions(): void {
    this.sessions.clear();
  }

  get loginCount(): number {
    return this.requests.filter(
      (r) => r.api === 'SYNO.API.Auth' && r.method === 'login'
    ).length;
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  /** All item-list requests, optionally filtered by album */
  listRequests(albumId?: number, kind: AlbumKind = 'person_id'): FakeRequest[] {
    return this.requests.filter(
      (r) =>
        r.api === 'SYNO.Foto.Browse.Item' &&
        r.method === 'list' &&
        (albumId === undefined || r.params[kind] === String(albumId))
    );
  }

  /** Install as implementation of a mocked axios.get */
  install(axiosGetMock: jest.Mock): void {
    axiosGetMock.mockImplementation(this.handle);
  }

  /**
   * axios.get compatible handler: (url, config) => Promise<{ data }>
   */
  handle = async (
    url: string,
    config: { params?: Record<string, unknown> } = {}
  ): Promise<AxiosLikeResponse> => {
    const request = this.parseRequest(url, config);
    this.requests.push(request);

    const fault = this.faults.find((f) => f.remaining > 0 && f.match(request));
    if (fault) {
      fault.remaining -= 1;
      return fault.respond(request);
    }

    switch (request.api) {
      case 'SYNO.API.Auth':
        return this.handleAuth(request);
      case 'SYNO.Foto.Browse.Item':
      case 'SYNO.FotoTeam.Browse.Item':
        return this.handleItemList(request);
      case 'SYNO.Foto.Thumbnail':
      case 'SYNO.FotoTeam.Thumbnail':
        return this.handleBinary(request, 'thumbnail');
      case 'SYNO.Foto.Download':
      case 'SYNO.FotoTeam.Download':
        return this.handleBinary(request, 'original');
      default:
        return this.error(SYNOLOGY_ERROR.UNKNOWN);
    }
  };

  private parseRequest(
    url: string,
    config: { params?: Record<string, unknown> }
  ): FakeRequest {
    let params: Record<string, string> = {};
    const queryIndex = url.indexOf('?');
    if (queryIndex >= 0) {
      const search = new URLSearchParams(url.slice(queryIndex + 1));
      for (const [key, value] of search) params[key] = value;
    }
    if (config.params) params = { ...params, ...toStringRecord(config.params) };
    return { url, api: params.api, method: params.method, params };
  }

  private error(code: number): AxiosLikeResponse {
    return { data: { success: false, error: { code } } };
  }

  private handleAuth(request: FakeRequest): AxiosLikeResponse {
    if (request.method === 'login') {
      if (this.authShouldFail) return this.error(SYNOLOGY_ERROR.AUTH_FAILED);
      this.sessionCounter += 1;
      const sid = `synthetic-sid-${this.sessionCounter}`;
      this.sessions.add(sid);
      return { data: { success: true, data: { sid } } };
    }
    if (request.method === 'logout') {
      const sid = request.params._sid;
      if (sid) {
        this.sessions.delete(sid);
        this.loggedOutSessions.push(sid);
      }
      return { data: { success: true } };
    }
    return this.error(SYNOLOGY_ERROR.UNKNOWN);
  }

  private isSessionValid(request: FakeRequest): boolean {
    const sid = request.params._sid;
    return sid !== undefined && this.sessions.has(sid);
  }

  private handleItemList(request: FakeRequest): AxiosLikeResponse {
    if (request.method !== 'list') return this.error(SYNOLOGY_ERROR.UNKNOWN);
    if (!this.isSessionValid(request)) {
      return this.error(SYNOLOGY_ERROR.SID_NOT_FOUND);
    }

    const limit = Number(request.params.limit ?? '0');
    const offset = Number(request.params.offset ?? '0');
    if (limit > this.maxLimit) {
      return this.error(SYNOLOGY_ERROR.INVALID_PARAMETER);
    }

    const kinds: AlbumKind[] = ['person_id', 'concept_id', 'geocoding_id'];
    const kind = kinds.find((k) => request.params[k] !== undefined);
    if (!kind) return this.error(SYNOLOGY_ERROR.INVALID_PARAMETER);

    const album = this.albums.get(albumKey(kind, Number(request.params[kind])));
    if (!album) return this.error(SYNOLOGY_ERROR.NOT_FOUND);

    return {
      data: {
        success: true,
        data: { list: album.slice(offset, offset + limit) }
      }
    };
  }

  private handleBinary(
    request: FakeRequest,
    variant: 'thumbnail' | 'original'
  ): AxiosLikeResponse {
    if (!this.isSessionValid(request)) {
      // Real DSM answers HTTP 200 with a JSON error body for invalid sessions
      return {
        data: Buffer.from(
          JSON.stringify({ success: false, error: { code: 119 } })
        ),
        headers: { 'content-type': 'application/json' },
        status: 200
      };
    }
    const id =
      stripQuotes(request.params.id) ??
      stripQuotes(request.params.unit_id)?.replace(/[[\]]/gu, '');
    const payload = `${variant}-bytes-for-synthetic-photo-${id}-`.repeat(4);
    return {
      data: Buffer.from(payload),
      headers: { 'content-type': 'image/jpeg' },
      status: 200
    };
  }
}

/** Fault helper: transport error (e.g. ECONNRESET) for matching requests */
export const networkError =
  (message = 'socket hang up'): (() => never) =>
  () => {
    throw new Error(message);
  };

/** Fault helper: Synology JSON error response */
export const apiError =
  (code: number): (() => AxiosLikeResponse) =>
  () => ({ data: { success: false, error: { code } } });

/** Matcher helper: item list request for an album at a given offset */
export const listAt =
  (
    albumId: number,
    offset?: number,
    kind: AlbumKind = 'person_id'
  ): ((request: FakeRequest) => boolean) =>
  (request) =>
    request.api === 'SYNO.Foto.Browse.Item' &&
    request.method === 'list' &&
    request.params[kind] === String(albumId) &&
    (offset === undefined || request.params.offset === String(offset));
