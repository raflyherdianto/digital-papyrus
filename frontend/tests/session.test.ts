import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  APIError, fetchWithSession, getCurrentUser, getPublicInvoice, login, logout,
  requestPasswordReset, uploadDraft, uploadImage,
} from '../src/lib/api.ts';
import {
  captureSession, clearSession, getToken, getUser, isSessionTerminated,
  redirectToLogin, requireSession, setSession, updateSessionUser, watchSession,
} from '../src/lib/session.ts';

const NOW = 1_800_000_000;
const customer = { id: 'one', role: 'customer' };
const admin = { id: 'two', role: 'superadmin' };
const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url');
const jwt = (claims: object) =>
  [encode({ alg: 'HS256', typ: 'JWT' }), encode(claims), encode('fixture')].join('.');
const token = jwt({ exp: NOW + 60 });

// Each test gets an in-memory browser. No server, account, or real storage is used.
function browser(t: TestContext, pathname = '/customer-dashboard') {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW * 1000 });
  const data = new Map([['cart', 'keep'], ['theme', 'dark']]);
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, String(value)),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
  };
  const redirects: string[] = [];
  // Keep the original pathname to simulate more responses while navigation is pending.
  const location = { pathname, replace: (next: string) => redirects.push(next) };
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false });
  const window = Object.assign(new EventTarget(), {
    localStorage: storage, document, location, setTimeout, clearTimeout,
  });
  const requests: RequestInit[] = [];
  let reply: () => Promise<Response> = async () => { throw Error('Unexpected fetch'); };
  const fetch = (_url: string, init: RequestInit = {}) => {
    requests.push(init);
    return reply();
  };

  for (const [key, value] of Object.entries({ window, location, document, localStorage: storage, fetch })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  setSession(token, customer);
  return {
    data, redirects, requests, window, document, location,
    respond(fn: () => Promise<Response>) { reply = fn; },
    expectCleared() {
      assert.deepEqual([...data], [['cart', 'keep'], ['theme', 'dark']]);
    },
  };
}

function terminated(error: unknown) {
  assert.ok(isSessionTerminated(error));
  assert.doesNotMatch(String(error), /invalid or expired token/i);
  return true;
}

test('invalid or missing JWT drops both session fields without touching other keys', (t) => {
  const b = browser(t, '/');
  for (const broken of [
    null, '', 'not-a-token', 'bad.base64.!', jwt({}), jwt({ exp: null }),
    jwt({ exp: String(NOW + 60) }), jwt({ exp: NOW - 1 }), jwt({ exp: NOW }),
  ]) {
    b.data.set('dp_user', JSON.stringify(customer));
    if (broken === null) b.data.delete('dp_token');
    else b.data.set('dp_token', broken);
    assert.equal(getUser(), null);
    assert.equal(getToken(), null);
    b.expectCleared();
  }
  assert.deepEqual(b.redirects, []);
});

test('a legacy session is valid until the exact exp boundary in seconds', (t) => {
  const b = browser(t);
  b.data.set('dp_user', JSON.stringify(customer));
  t.mock.timers.tick(59_999);
  assert.equal(getToken(), token);
  assert.deepEqual(getUser(), customer);
  t.mock.timers.tick(1);
  assert.equal(getToken(), null);
  b.expectCleared();
  assert.deepEqual(b.redirects, []);
});

for (const area of ['admin', 'customer'] as const) {
  test(area + ' guard blocks expired content and redirects exactly once', (t) => {
    const b = browser(t, '/' + area + '-dashboard');
    setSession(token, area === 'admin' ? admin : customer);
    assert.equal(requireSession(area), true);
    t.mock.timers.tick(60_000);
    assert.equal(requireSession(area), false);
    assert.equal(requireSession(area), false);
    redirectToLogin(area);
    b.expectCleared();
    assert.deepEqual(b.redirects, ['/' + area + '-login']);
  });
}

test('valid customer denied the admin dashboard keeps their session', (t) => {
  const b = browser(t, '/admin-dashboard');
  assert.equal(requireSession('admin'), false);
  assert.deepEqual(b.redirects, ['/customer-dashboard']);
  assert.equal(getToken(), token);
});

test('login, registration and public pages never redirect to login on a passive check', (t) => {
  const b = browser(t);
  clearSession();
  for (const path of ['/admin-login', '/customer-login/', '/customer-register', '/katalog', '/']) {
    b.location.pathname = path;
    redirectToLogin();
  }
  assert.deepEqual(b.redirects, []);
});

test('active tab expires on schedule and the watcher can be stopped', (t) => {
  const b = browser(t);
  const states: boolean[] = [];
  const stop = watchSession('customer', (ok) => states.push(ok));
  t.mock.timers.tick(59_999);
  assert.deepEqual(states, [true]);
  t.mock.timers.tick(1);
  assert.deepEqual(states, [true, false]);
  b.expectCleared();
  assert.deepEqual(b.redirects, ['/customer-login']);
  stop();
  setSession(jwt({ exp: NOW + 120 }), customer);
  b.window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(60_000);
  assert.deepEqual(states, [true, false]);
});

for (const event of ['visibilitychange', 'focus', 'pageshow']) {
  test(event + ' revalidates after suspended timers', (t) => {
    const b = browser(t, '/admin-orders');
    setSession(token, admin);
    const states: boolean[] = [];
    const stop = watchSession('admin', (active) => states.push(active));
    t.after(stop);
    t.mock.timers.setTime((NOW + 90) * 1000);
    assert.deepEqual(states, [true]);
    (event === 'visibilitychange' ? b.document : b.window).dispatchEvent(new Event(event));
    assert.deepEqual(states, [true, false]);
    assert.deepEqual(b.redirects, ['/admin-login']);
    b.expectCleared();
  });
}

test('another tab logging out also invalidates the visible dashboard', (t) => {
  const b = browser(t);
  const states: boolean[] = [];
  t.after(watchSession('customer', (active) => states.push(active)));
  b.data.delete('dp_token');
  b.window.dispatchEvent(Object.assign(new Event('storage'), { key: 'dp_token', newValue: null }));
  assert.deepEqual(states, [true, false]);
  assert.deepEqual(b.redirects, ['/customer-login']);
  b.expectCleared();
});

test('protected calls with an expired token do not reach the API', async (t) => {
  const b = browser(t);
  t.mock.timers.tick(60_000);
  await assert.rejects(getCurrentUser(), terminated);
  assert.equal(b.requests.length, 0);
  b.expectCleared();
  assert.deepEqual(b.redirects, ['/customer-login']);
});

test('concurrent authenticated JSON/direct 401s terminate once before body parsing', async (t) => {
  const b = browser(t, '/admin-orders');
  setSession(token, admin);
  b.respond(async () => new Response('Invalid or expired token', { status: 401 }));
  await Promise.all([
    assert.rejects(getCurrentUser(), terminated),
    assert.rejects(fetchWithSession('/api/v1/orders'), terminated),
  ]);
  assert.equal(b.requests.length, 2);
  for (const req of b.requests) assert.equal(new Headers(req.headers).get('Authorization'), 'Bearer ' + token);
  b.expectCleared();
  assert.deepEqual(b.redirects, ['/admin-login']);
});

for (const kind of ['image', 'draft']) {
  test(kind + ' upload intercepts 401 without overriding the multipart boundary', async (t) => {
    const b = browser(t);
    b.respond(async () => new Response(null, { status: 401 }));
    const file = new File(['test'], 'test.txt');
    await assert.rejects(kind === 'image' ? uploadImage(file) : uploadDraft(file, 'one'), terminated);
    const { headers, body } = b.requests[0];
    assert.equal(new Headers(headers).get('Authorization'), 'Bearer ' + token);
    assert.equal(new Headers(headers).has('Content-Type'), false);
    assert.ok(body instanceof FormData);
    assert.ok(body.has(kind));
    b.expectCleared();
    assert.deepEqual(b.redirects, ['/customer-login']);
  });
}

for (const scenario of ['new token', 'same token', 'another tab, same token']) {
  test('late 401 does not invalidate a newer login: ' + scenario, async (t) => {
    const b = browser(t);
    const otherLogin = b.data.get('dp_user')!;
    setSession(token, customer);
    const old = captureSession()!;
    const pending = Promise.withResolvers<Response>();
    b.respond(() => pending.promise);
    const request = getCurrentUser();
    assert.equal(b.requests.length, 1);
    const next = scenario === 'new token' ? jwt({ exp: NOW + 300 }) : token;
    if (scenario === 'another tab, same token') {
      // A different sign-in was already persisted, but storage events are still queued.
      b.data.set('dp_user', otherLogin);
    } else {
      setSession(next, customer);
    }
    pending.resolve(new Response(null, { status: 401 }));
    await assert.rejects(request, terminated);
    assert.equal(updateSessionUser(old, admin), false);
    assert.equal(getToken(), next);
    assert.deepEqual(getUser(), customer);
    assert.deepEqual(b.redirects, []);
  });
}

test('a late success cannot render data from a previous login', async (t) => {
  const b = browser(t);
  const pending = Promise.withResolvers<Response>();
  b.respond(() => pending.promise);
  const request = getCurrentUser();
  assert.equal(b.requests.length, 1);
  const next = jwt({ exp: NOW + 300 });
  setSession(next, admin);
  pending.resolve(Response.json({ success: true, data: customer }));
  await assert.rejects(request, terminated);
  assert.equal(getToken(), next);
  assert.deepEqual(getUser(), admin);
  assert.deepEqual(b.redirects, []);
});

test('restoring a protected page from history retries a previous login navigation once', (t) => {
  const b = browser(t);
  t.after(watchSession('customer'));
  clearSession();
  b.window.dispatchEvent(new Event('pageshow'));
  assert.deepEqual(b.redirects, ['/customer-login']);
  b.window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  b.window.dispatchEvent(new Event('focus'));
  assert.deepEqual(b.redirects, ['/customer-login', '/customer-login']);
});

for (const method of ['profile', 'image', 'draft']) {
  test(method + ': discard a protected response if sign-in changes while decoding JSON', async (t) => {
    const b = browser(t);
    const next = jwt({ exp: NOW + 300 });
    const response = Response.json({ success: true, data: { id: 'earlier' } });
    const read = response.json.bind(response);
    response.json = async () => {
      const result = await read();
      setSession(next, admin);
      return result;
    };
    b.respond(async () => response);
    const file = new File(['test'], 'test.txt');
    const request = method === 'profile' ? getCurrentUser() :
      method === 'image' ? uploadImage(file) : uploadDraft(file, 'one');
    await assert.rejects(request, terminated);
    assert.equal(getToken(), next);
    assert.deepEqual(getUser(), admin);
    assert.deepEqual(b.redirects, []);
  });
}

for (const { stage, path, redirects } of [
  { stage: 'waiting for HTTP', path: '/katalog', redirects: [] },
  { stage: 'decoding the body', path: '/admin-orders', redirects: ['/admin-login'] },
]) {
  test('expiry while ' + stage + ' discards a protected success without a watcher', async (t) => {
    const b = browser(t, path);
    if (path === '/admin-orders') setSession(token, admin);
    const pending = Promise.withResolvers<Response>();
    const response = Response.json({ success: true, data: { id: 'earlier' } });
    const read = response.json.bind(response);
    if (stage === 'decoding the body') {
      response.json = async () => {
        const result = await read();
        t.mock.timers.tick(60_000);
        return result;
      };
    }
    b.respond(() => pending.promise);
    const request = getCurrentUser();
    assert.equal(b.requests.length, 1);
    if (stage === 'waiting for HTTP') t.mock.timers.tick(60_000);
    pending.resolve(response);
    await assert.rejects(request, terminated);
    b.expectCleared();
    assert.deepEqual(b.redirects, redirects);
  });
}

test('profile edits on the same login do not shield a genuine 401', async (t) => {
  const b = browser(t);
  const pending = Promise.withResolvers<Response>();
  b.respond(() => pending.promise);
  const request = getCurrentUser();
  assert.equal(updateSessionUser(captureSession()!, { ...customer, name: 'Edited' }), true);
  pending.resolve(new Response(null, { status: 401 }));
  await assert.rejects(request, terminated);
  b.expectCleared();
  assert.deepEqual(b.redirects, ['/customer-login']);
});

test('credential and public 401 errors keep their message and never send a token', async (t) => {
  const b = browser(t, '/customer-login');
  const message = 'Incorrect credentials';
  b.respond(async () => Response.json({ success: false, message }, { status: 401 }));
  for (const call of [
    () => login('user@example.invalid', 'test'),
    () => requestPasswordReset('user@example.invalid'),
    () => getPublicInvoice('test'),
  ]) {
    await assert.rejects(call(), { name: 'APIError', status: 401, message });
  }
  assert.equal(b.requests.length, 3);
  for (const req of b.requests) assert.equal(new Headers(req.headers).has('Authorization'), false);
  assert.equal(getToken(), token);
  assert.deepEqual(b.redirects, []);
});

test('403 and transport failures do not invalidate a live session', async (t) => {
  const b = browser(t);
  b.respond(async () => Response.json({ success: false, message: 'Forbidden' }, { status: 403 }));
  await assert.rejects(getCurrentUser(), (e) => e instanceof APIError && e.status === 403);
  const offline = new TypeError('Offline');
  b.respond(async () => { throw offline; });
  await assert.rejects(getCurrentUser(), (e) => e === offline);
  assert.equal(getToken(), token);
  assert.deepEqual(getUser(), customer);
  assert.deepEqual(b.redirects, []);
});

test('a paused tab with a long-lived token never expires at a timer overflow', (t) => {
  const b = browser(t);
  const lifetime = 30 * 24 * 60 * 60;
  setSession(jwt({ exp: NOW + lifetime }), customer);
  const states: boolean[] = [];
  const stop = watchSession('customer', (active) => states.push(active));
  t.mock.timers.tick(2_147_483_647);
  assert.deepEqual(states, [true]);
  t.mock.timers.tick(lifetime * 1000 - 2_147_483_647);
  assert.deepEqual(states, [true, false]);
  assert.deepEqual(b.redirects, ['/customer-login']);
  stop();
});

test('a protected request on a public page can expire without forcing a navigation', async (t) => {
  const b = browser(t, '/katalog');
  b.respond(async () => Response.json({ message: 'Invalid or expired token' }, { status: 401 }));
  await assert.rejects(getCurrentUser(), terminated);
  b.expectCleared();
  assert.deepEqual(b.redirects, []);
});

test('the authenticated transport accepts only API-relative paths', async (t) => {
  const b = browser(t);
  await assert.rejects(fetchWithSession('https://example.invalid/api/v1/auth/me'), TypeError);
  assert.equal(b.requests.length, 0);
  assert.equal(getToken(), token);
  b.respond(async () => Response.json({ success: true, data: customer }));
  assert.deepEqual(await getCurrentUser(), customer);
  assert.equal(new Headers(b.requests[0].headers).get('Authorization'), 'Bearer ' + token);
});

test('valid login and explicit logout preserve unrelated data', async (t) => {
  const b = browser(t, '/customer-login');
  clearSession();
  b.respond(async () => Response.json({ success: true, data: { token, user: customer } }));
  const result = await login('user@example.invalid', 'test');
  setSession(result.token, result.user);
  assert.equal(requireSession('customer'), true);
  assert.deepEqual(getUser(), customer);
  b.respond(async () => Response.json({ success: true }));
  await logout();
  clearSession();
  b.expectCleared();
  assert.deepEqual(b.redirects, []);
});
