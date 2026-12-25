import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient, isNativeFetch, shouldUseXhrTransport } from '../../../services/apiClient';
import { clearAuthToken } from '../../../services/authSession';

const EMPTY_PLAN = {
  schemaVersion: 1,
  floorplanVersion: 1,
  unit: 'm',
  rooms: [],
  walls: [],
  furniture: [],
};

class FakeXMLHttpRequest {
  static instances: FakeXMLHttpRequest[] = [];
  method = '';
  url = '';
  status = 200;
  statusText = 'OK';
  responseText = JSON.stringify(EMPTY_PLAN);
  responseType = '';
  timeout = 0;
  withCredentials = false;
  requestHeaders: Record<string, string> = {};
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXMLHttpRequest.instances.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(key: string, value: string): void {
    this.requestHeaders[key] = value;
  }

  getAllResponseHeaders(): string {
    return 'content-type: application/json\r\n';
  }

  send(): void {
    queueMicrotask(() => this.onload?.());
  }

  abort(): void {
    this.onabort?.();
  }

  addEventListener(): void {}

  removeEventListener(): void {}
}

function nativeLookingFetch(
  implementation: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return new Proxy(function fetch() {}, {
    apply: (_target, _thisArg, args: [RequestInfo | URL, RequestInit?]) => implementation(...args),
  }) as unknown as typeof fetch;
}

describe('apiClient fetch/XHR transport resilience', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAuthToken();
    FakeXMLHttpRequest.instances = [];
  });

  it('detects non-native fetch wrappers and keeps native-looking fetch on the native path', () => {
    const wrapped = async () => new Response('{}');
    const nativeLooking = nativeLookingFetch(async () => new Response('{}'));
    expect(isNativeFetch(wrapped)).toBe(false);
    expect(isNativeFetch(nativeLooking)).toBe(true);
    expect(shouldUseXhrTransport('/api/floorplan', wrapped, true)).toBe(true);
    expect(shouldUseXhrTransport('/api/floorplan', nativeLooking, true)).toBe(false);
  });

  it('uses native fetch exactly once in normal browsers and never calls XHR on success', async () => {
    let xhrCreated = 0;
    class ForbiddenXhr {
      constructor() {
        xhrCreated += 1;
        throw new Error('XHR must not be used when native fetch succeeds');
      }
    }
    const implementation = vi.fn(async () => new Response(JSON.stringify(EMPTY_PLAN), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', nativeLookingFetch(implementation));
    vi.stubGlobal('XMLHttpRequest', ForbiddenXhr);

    await expect(apiClient.getFloorplan()).resolves.toMatchObject({ floorplanVersion: 1 });
    expect(implementation).toHaveBeenCalledTimes(1);
    expect(xhrCreated).toBe(0);
  });

  it('routes a wrapped fetch directly through same-origin XHR without duplicating the successful request', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('wrapped fetch should not be invoked');
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);

    await expect(apiClient.getFloorplan()).resolves.toMatchObject({ floorplanVersion: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeXMLHttpRequest.instances).toHaveLength(1);
    expect(FakeXMLHttpRequest.instances[0].method).toBe('GET');
    expect(FakeXMLHttpRequest.instances[0].url).toBe('/api/floorplan');
  });

  it('falls back once to XHR after a fetch network error and does not retry after a successful fallback', async () => {
    const implementation = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', nativeLookingFetch(implementation));
    vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);

    await expect(apiClient.getFloorplan()).resolves.toMatchObject({ floorplanVersion: 1 });
    expect(implementation).toHaveBeenCalledTimes(1);
    expect(FakeXMLHttpRequest.instances).toHaveLength(1);
  });

  it('does not fall back when fetch already received an HTTP error response', async () => {
    const implementation = vi.fn(async () => new Response(JSON.stringify({ error: 'server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', nativeLookingFetch(implementation));
    vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);

    await expect(apiClient.getFloorplan()).rejects.toMatchObject({ status: 500 });
    expect(implementation).toHaveBeenCalledTimes(1);
    expect(FakeXMLHttpRequest.instances).toHaveLength(0);
  });

  it('reads and updates the environment simulation contract through apiClient', async () => {
    const implementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/env/simulation' && init?.method === 'PUT') {
        expect(JSON.parse(String(init.body))).toEqual({ enabled: true, intervalSeconds: 20 });
        return new Response(JSON.stringify({ enabled: true, intervalSeconds: 20, lastUpdatedAt: '2026-12-25T10:00:00.000Z' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ enabled: false, intervalSeconds: 15 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', nativeLookingFetch(implementation));
    vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);

    await expect(apiClient.getEnvironmentSimulation()).resolves.toMatchObject({ enabled: false, intervalSeconds: 15, status: 'stopped' });
    await expect(apiClient.updateEnvironmentSimulation({ enabled: true, intervalSeconds: 20 })).resolves.toMatchObject({
      enabled: true,
      intervalSeconds: 20,
      status: 'running',
    });
    expect(implementation).toHaveBeenCalledTimes(2);
  });

  it('does not replay a native POST after a network error to avoid duplicate side effects', async () => {
    const implementation = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', nativeLookingFetch(implementation));
    vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);

    await expect(apiClient.sendDeviceCommand({
      requestId: 'no-duplicate-post',
      deviceId: 'dev-light-living',
      capabilityKey: 'brightness',
      value: 50,
    })).rejects.toMatchObject({ status: 0 });
    expect(implementation).toHaveBeenCalledTimes(1);
    expect(FakeXMLHttpRequest.instances).toHaveLength(0);
  });
});
