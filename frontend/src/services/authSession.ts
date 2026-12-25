const TOKEN_KEY = 'lumina_auth_token';
const LOGGED_OUT_KEY = 'lumina_auth_logged_out';

let memoryToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getAuthToken(): string | null {
  const store = storage();
  if (store) return store.getItem(TOKEN_KEY) ?? memoryToken;
  return memoryToken;
}

export function setAuthToken(token: string): void {
  memoryToken = token;
  const store = storage();
  if (store) {
    store.setItem(TOKEN_KEY, token);
    store.removeItem(LOGGED_OUT_KEY);
  }
}

export function clearAuthToken(options?: { markLoggedOut?: boolean }): void {
  memoryToken = null;
  const store = storage();
  if (store) {
    store.removeItem(TOKEN_KEY);
    if (options?.markLoggedOut) store.setItem(LOGGED_OUT_KEY, '1');
  }
}

export function isExplicitlyLoggedOut(): boolean {
  return storage()?.getItem(LOGGED_OUT_KEY) === '1';
}

export function clearExplicitLoggedOutMarker(): void {
  storage()?.removeItem(LOGGED_OUT_KEY);
}

export function registerUnauthorizedHandler(handler: () => void): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null;
  };
}

export function notifyUnauthorized(): void {
  clearAuthToken();
  unauthorizedHandler?.();
}
