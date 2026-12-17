/**
 * Browser session UX only. JWT decoding here is not signature verification;
 * the backend remains authoritative for authentication and authorization.
 */
export type SessionArea = 'admin' | 'customer';

export interface SessionSnapshot {
  readonly token: string;
  readonly version: number;
}

const TOKEN_KEY = 'dp_token';
const USER_KEY = 'dp_user';
// Stored with the existing user JSON, never as another persistent key.
const GENERATION_KEY = '__dp_client_session_v1';
const MAX_TIMEOUT_MS = 0x7fffffff;
const BASE64_URL = /^[A-Za-z0-9_-]+$/;
const ADMIN_PATHS = new Set([
  '/admin-accounting', '/admin-catalog', '/admin-category', '/admin-dashboard',
  '/admin-orders', '/admin-reviews', '/admin-service', '/admin-settings', '/admin-user',
]);
const CUSTOMER_PATHS = new Set([
  '/customer-cart', '/customer-dashboard', '/customer-profile',
  '/customer-publish', '/customer-transactions',
]);

interface StoredSession {
  storage: Storage;
  token: string | null;
  rawUser: string | null;
  generation: string | null;
  user: unknown;
}

interface ValidSession extends SessionSnapshot {
  expiresAt: number;
  user: unknown;
}

let observedStorage: Storage | null = null;
let observedToken: string | null = null;
let observedGeneration: string | null = null;
let version = 0;
let generationCounter = 0;
let redirectPending: { browser: Window; from: string; to: string } | null = null;
const listeners = new Set<() => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function browserStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

function decodeJson(segment: string): unknown {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const bytes = Uint8Array.from(atob(padded), (value) => value.charCodeAt(0));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function parseExpiry(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !BASE64_URL.test(part) || part.length % 4 === 1)) {
    return null;
  }
  try {
    const header = decodeJson(parts[0]);
    const payload = decodeJson(parts[1]);
    const exp = isRecord(payload) ? payload.exp : undefined;
    if (!isRecord(header) || typeof header.alg !== 'string' || !header.alg || header.alg.toLowerCase() === 'none') {
      return null;
    }
    return typeof exp === 'number' && Number.isFinite(exp) ? exp : null;
  } catch {
    return null;
  }
}

function decodeStoredUser(rawUser: string | null): Pick<StoredSession, 'generation' | 'user'> {
  if (rawUser === null) return { generation: null, user: null };
  try {
    const value: unknown = JSON.parse(rawUser);
    const meta = isRecord(value) ? value[GENERATION_KEY] : undefined;
    if (!isRecord(value) || !isRecord(meta) || typeof meta.generation !== 'string' || !meta.generation) {
      return { generation: null, user: value };
    }
    if (meta.boxed === true) return { generation: meta.generation, user: value.user };
    const { [GENERATION_KEY]: _meta, ...user } = value;
    return { generation: meta.generation, user };
  } catch {
    return { generation: null, user: null };
  }
}

function encodeStoredUser(user: unknown, generation: string | null): string {
  const json = JSON.stringify(user) ?? 'null';
  if (generation === null) return json;
  const value: unknown = JSON.parse(json);
  // Keep regular user fields top-level for any pre-existing reader of the JSON.
  if (isRecord(value) && !Object.prototype.hasOwnProperty.call(value, GENERATION_KEY)) {
    return JSON.stringify({ ...value, [GENERATION_KEY]: { generation } });
  }
  return JSON.stringify({ user: value, [GENERATION_KEY]: { generation, boxed: true } });
}

function newGeneration(): string {
  // This is a local version marker, not an auth credential.
  return globalThis.crypto?.randomUUID?.()
    ?? [Date.now(), ++generationCounter, Math.random().toString(36).slice(2)].join('-');
}

function readStoredSession(): StoredSession | null {
  const storage = browserStorage();
  if (storage === null) return null;
  try {
    // A different tab can replace both keys before its storage event is delivered.
    // Guard the read against a concurrent change to the user generation record.
    for (let attempt = 0; attempt < 2; attempt++) {
      const rawUser = storage.getItem(USER_KEY);
      const token = storage.getItem(TOKEN_KEY);
      if (rawUser === storage.getItem(USER_KEY)) {
        return { storage, token, rawUser, ...decodeStoredUser(rawUser) };
      }
    }
  } catch {
    // Browser storage can be disallowed or no longer accessible.
  }
  return null;
}

function observe(stored: StoredSession): number {
  if (observedStorage !== stored.storage || observedToken !== stored.token || observedGeneration !== stored.generation) {
    observedStorage = stored.storage;
    observedToken = stored.token;
    observedGeneration = stored.generation;
    version++;
  }
  return version;
}

function notifySessionChange(): void {
  for (const listener of [...listeners]) listener();
}

function sameStoredValue({ storage, token, rawUser }: StoredSession): boolean {
  return storage.getItem(TOKEN_KEY) === token && storage.getItem(USER_KEY) === rawUser;
}

function removeIfUnchanged(stored: StoredSession): boolean {
  const { storage, token, rawUser } = stored;
  try {
    if (!sameStoredValue(stored)) return false;
    if (token !== null) storage.removeItem(TOKEN_KEY);
    if (rawUser !== null && storage.getItem(TOKEN_KEY) === null && storage.getItem(USER_KEY) === rawUser) {
      storage.removeItem(USER_KEY);
    }
  } catch {
    return false;
  }
  const latest = readStoredSession();
  if (latest !== null) observe(latest);
  if (token !== null || rawUser !== null) notifySessionChange();
  return latest !== null && latest.token === null && latest.rawUser === null;
}

function currentSession(): ValidSession | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    const stored = readStoredSession();
    if (stored === null) return null;
    const currentVersion = observe(stored);
    const expiresAt = stored.token === null ? null : parseExpiry(stored.token);
    if (stored.token !== null && expiresAt !== null && Date.now() / 1000 < expiresAt) {
      return { token: stored.token, version: currentVersion, expiresAt, user: stored.user };
    }
    if ((stored.token === null && stored.rawUser === null) || removeIfUnchanged(stored)) return null;
  }
  return null;
}

function readMatchingSession(snapshot: SessionSnapshot): StoredSession | null {
  const stored = readStoredSession();
  if (stored === null) return null;
  const currentVersion = observe(stored);
  return stored.token === snapshot.token && currentVersion === snapshot.version ? stored : null;
}

export function getToken(): string | null {
  return currentSession()?.token ?? null;
}

export function getUser<T = unknown>(): T | null {
  return (currentSession()?.user ?? null) as T | null;
}

export function captureSession(): SessionSnapshot | null {
  const session = currentSession();
  return session === null ? null : { token: session.token, version: session.version };
}

export function setSession(token: string, user: unknown): void {
  const expiresAt = parseExpiry(token);
  if (expiresAt === null || Date.now() / 1000 >= expiresAt) throw new SessionTerminatedError();
  const previous = readStoredSession();
  if (previous === null) throw new SessionTerminatedError('Penyimpanan sesi tidak tersedia.');
  const rawUser = encodeStoredUser(user, newGeneration());
  const { storage } = previous;
  // Publish the new generation before writing the token, so same-token logins
  // still supersede captures from an earlier login.
  storage.setItem(USER_KEY, rawUser);
  try {
    storage.setItem(TOKEN_KEY, token);
  } catch (error) {
    if (storage.getItem(USER_KEY) === rawUser && storage.getItem(TOKEN_KEY) === previous.token) {
      if (previous.rawUser === null) storage.removeItem(USER_KEY);
      else storage.setItem(USER_KEY, previous.rawUser);
    }
    throw error;
  }
  const latest = readStoredSession();
  if (latest !== null) observe(latest);
  redirectPending = null;
  notifySessionChange();
}

export function updateSessionUser(snapshot: SessionSnapshot, user: unknown): boolean {
  const stored = readMatchingSession(snapshot);
  if (stored === null) return false;
  try {
    const value = encodeStoredUser(user, stored.generation);
    if (!sameStoredValue(stored)) return false;
    stored.storage.setItem(USER_KEY, value);
  } catch {
    return false;
  }
  notifySessionChange();
  return true;
}

export function clearSession(): void {
  const stored = readStoredSession();
  if (stored !== null) removeIfUnchanged(stored);
}

export function isCurrentSession(snapshot: SessionSnapshot): boolean {
  return readMatchingSession(snapshot) !== null;
}

/** Recheck a completed request without touching a replacement login. */
export function checkSessionSnapshot(snapshot: SessionSnapshot): 'current' | 'expired' | 'stale' {
  const stored = readMatchingSession(snapshot);
  if (stored === null) return 'stale';
  const expiresAt = parseExpiry(snapshot.token);
  if (expiresAt !== null && Date.now() / 1000 < expiresAt) return 'current';
  return removeIfUnchanged(stored) ? 'expired' : 'stale';
}

export function invalidateSession(snapshot: SessionSnapshot): boolean {
  const stored = readMatchingSession(snapshot);
  return stored !== null && removeIfUnchanged(stored);
}

export class SessionTerminatedError extends Error {
  constructor(message = 'Sesi berakhir. Silakan masuk kembali.') {
    super(message);
    this.name = 'SessionTerminatedError';
  }
}

export function isSessionTerminated(error: unknown): error is SessionTerminatedError {
  return error instanceof SessionTerminatedError;
}

function pathFor(browser: Window): string {
  return browser.location.pathname.replace(/\/+$/, '') || '/';
}

function protectedArea(path: string): SessionArea | null {
  if (ADMIN_PATHS.has(path)) return 'admin';
  if (CUSTOMER_PATHS.has(path)) return 'customer';
  return null;
}

function replacePath(browser: Window, target: string): boolean {
  const current = pathFor(browser);
  if (current === target || (
    redirectPending?.browser === browser && redirectPending.from === current && redirectPending.to === target
  )) return false;
  redirectPending = { browser, from: current, to: target };
  try {
    browser.location.replace(target);
    return true;
  } catch {
    redirectPending = null;
    return false;
  }
}

export function redirectToLogin(area?: SessionArea): boolean {
  if (typeof window === 'undefined') return false;
  const currentArea = protectedArea(pathFor(window));
  if (currentArea === null || (area !== undefined && area !== currentArea)) return false;
  return replacePath(window, currentArea === 'admin' ? '/admin-login' : '/customer-login');
}

function allowSession(area: SessionArea, session: ValidSession | null): session is ValidSession {
  if (session === null) {
    redirectToLogin(area);
    return false;
  }
  if (area === 'admin') {
    const role = isRecord(session.user) ? session.user.role : null;
    if (role !== 'admin' && role !== 'superadmin') {
      if (typeof role !== 'string' || !role) redirectToLogin(area);
      else if (typeof window !== 'undefined' && protectedArea(pathFor(window)) === 'admin') {
        replacePath(window, '/customer-dashboard');
      }
      return false;
    }
  }
  return true;
}

export function requireSession(area: SessionArea): boolean {
  return allowSession(area, currentSession());
}

export function watchSession(area: SessionArea, onState?: (active: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const browser = window;
  const doc = browser.document ?? (typeof document !== 'undefined' ? document : null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous: { active: boolean; version: number | null } | undefined;
  let stopped = false;
  let checking = false;

  function refresh(): void {
    if (stopped || checking) return;
    checking = true;
    try {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      const session = currentSession();
      const active = allowSession(area, session);
      const currentVersion = active ? session.version : null;
      if (previous === undefined || previous.active !== active || previous.version !== currentVersion) {
        previous = { active, version: currentVersion };
        onState?.(active);
      }
      if (!stopped && active) {
        const remaining = Math.ceil((session.expiresAt - Date.now() / 1000) * 1000);
        timer = setTimeout(refresh, Math.max(0, Math.min(remaining, MAX_TIMEOUT_MS)));
      }
    } finally {
      checking = false;
    }
  }

  function onStorage(event: StorageEvent): void {
    if (event.storageArea && event.storageArea !== browserStorage()) return;
    if (event.key == null || event.key === TOKEN_KEY || event.key === USER_KEY) refresh();
  }

  function onPageShow(event: PageTransitionEvent): void {
    if (event.persisted && redirectPending?.browser === browser) redirectPending = null;
    refresh();
  }

  listeners.add(refresh);
  browser.addEventListener('focus', refresh);
  browser.addEventListener('pageshow', onPageShow);
  browser.addEventListener('storage', onStorage);
  doc?.addEventListener('visibilitychange', refresh);
  refresh();

  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    listeners.delete(refresh);
    browser.removeEventListener('focus', refresh);
    browser.removeEventListener('pageshow', onPageShow);
    browser.removeEventListener('storage', onStorage);
    doc?.removeEventListener('visibilitychange', refresh);
  };
}
