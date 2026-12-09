import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateKeyPair, SignJWT, jwtVerify, exportSPKI } from 'jose';
import { catalog, validatePrices, validateSubmission } from '../src/prices.js';
import { sign, verify, session, checkMutation, startLogin, finishLogin, FLOW_COOKIE, SESSION_COOKIE } from '../src/auth.js';
import { GitHub } from '../src/github.js';
import { createWorker } from '../src/worker.js';
const prices = JSON.parse(await readFile(new URL('../../data/prices.json', import.meta.url)));
const sha = 'a'.repeat(40);
const env = { APP_ORIGIN: 'https://editor.example.com', SESSION_SECRET: 'test-only-secret-that-is-longer-than-thirty-two-characters',
  ALLOWED_EMAILS: 'time2dive3@gmail.com', GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'secret',
  GITHUB_APP_ID: '123', GITHUB_INSTALLATION_ID: '456', GITHUB_APP_PRIVATE_KEY: 'test-key', GITHUB_OWNER: 'paulb00th', GITHUB_REPO: 'kona-hydrostatic-testing', GITHUB_BRANCH: 'main',
  ASSETS: { fetch: () => new Response('<h1>Editor</h1>') } };
const user = { email: 'time2dive3@gmail.com', sub: 'google-user', csrf: 'test-csrf' };
async function request(path, options = {}, payload = user) {
  const token = await sign(payload, env, 'session', '1h');
  return new Request(env.APP_ORIGIN + path, { ...options, headers: { Cookie: `${SESSION_COOKIE}=${token}`, ...options.headers } });
}
test('catalog and website prices agree; cents survive without rounding', () => {
  assert.equal(catalog.length, new Set(catalog.map(i => i.id)).size);
  assert.deepEqual(validatePrices(prices), prices);
  assert.equal(prices['eddy-only'], 750);
});
for (const [name, change] of Object.entries({
  'added item': p => { p.newItem = 100; }, 'removed item': p => { delete p.visual; },
  'negative price': p => { p.visual = -1; }, 'fractional cents': p => { p.visual = 100.1; },
  'string': p => { p.visual = '100'; }, 'too large': p => { p.visual = 1000001; },
  'invalid parts range': p => { p['regulator-parts-low'] = 99999; },
  'injected markup': p => { p.visual = '<script>alert(1)</script>'; }
})) test('rejects ' + name, () => { const p = { ...prices }; change(p); assert.throws(() => validatePrices(p)); });
test('rejects arbitrary file, branch or metadata changes', () => {
  for (const extra of ['path','branch','label','section']) assert.throws(() => validateSubmission({ sha, prices, [extra]: 'evil' }));
});
test('sessions are signed, expire, and cannot be confused with login state', async () => {
  const token = await sign(user, env, 'session', '1h');
  assert.equal((await verify(token, env, 'session')).email, user.email);
  await assert.rejects(verify(token, env, 'login'));
  await assert.rejects(verify(token.slice(0, -8) + 'tampered', env, 'session'));
  await assert.rejects(verify(await sign(user, env, 'session', '-1s'), env, 'session'));
});
test('removing an allowed email revokes existing session access', async () => {
  await assert.rejects(session(await request('/api/session'), { ...env, ALLOWED_EMAILS: 'other@gmail.com' }), { status: 403 });
});
test('mutations require correct origin and CSRF token', () => {
  assert.throws(() => checkMutation(new Request(env.APP_ORIGIN), env, user), { status: 403 });
  assert.throws(() => checkMutation(new Request(env.APP_ORIGIN, { headers: { Origin: 'https://evil.test', 'X-CSRF-Token': user.csrf } }), env, user));
  checkMutation(new Request(env.APP_ORIGIN, { headers: { Origin: env.APP_ORIGIN, 'X-CSRF-Token': user.csrf } }), env, user);
});
test('Google login uses state, nonce, PKCE and secure cookies', async () => {
  const res = await startLogin(env); const target = new URL(res.headers.get('Location'));
  assert.equal(target.origin, 'https://accounts.google.com');
  for (const key of ['state','nonce','code_challenge']) assert.ok(target.searchParams.get(key));
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(target.searchParams.get('scope'), 'openid email');
  assert.match(res.headers.get('Set-Cookie'), /Secure; HttpOnly; SameSite=Lax/);
});
test('OAuth callback rejects mismatched state before any token exchange', async () => {
  const token = await sign({ state: 'right', nonce: 'nonce', verifier: 'verifier' }, env, 'login', '10m');
  const req = new Request(env.APP_ORIGIN + '/auth/callback?state=wrong&code=code', { headers: { Cookie: `${FLOW_COOKIE}=${token}` } });
  await assert.rejects(finishLogin(req, env, { fetch: () => assert.fail('must not exchange') }), { status: 400 });
});
test('OAuth callback verifies signed Google claims, nonce and approved account', async () => {
  const keys = await generateKeyPair('RS256');
  const flow = { state: 'state', nonce: 'nonce', verifier: 'verifier' };
  const flowToken = await sign(flow, env, 'login', '10m');
  const req = new Request(env.APP_ORIGIN + '/auth/callback?state=state&code=code', { headers: { Cookie: `${FLOW_COOKIE}=${flowToken}` } });
  async function run(overrides = {}, audience = env.GOOGLE_CLIENT_ID) {
    const id = await new SignJWT({ ...user, nonce: flow.nonce, email_verified: true, ...overrides }).setProtectedHeader({ alg: 'RS256' }).setIssuer('https://accounts.google.com').setAudience(audience).setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
    return finishLogin(req, env, { fetch: async (url, options) => {
      assert.equal(options.body.get('code_verifier'), flow.verifier);
      return Response.json({ id_token: id });
    }, verifyGoogle: (token, _, options) => jwtVerify(token, keys.publicKey, options) });
  }
  const success = await run(); assert.equal(success.status, 302); assert.match(success.headers.get('Set-Cookie'), /__Host-kona-session=/);
  await assert.rejects(run({ email: 'intruder@gmail.com' }), { status: 403 });
  await assert.rejects(run({ email_verified: false }), { status: 403 });
  await assert.rejects(run({ nonce: 'wrong' }), { status: 403 });
  await assert.rejects(run({}, 'another-client'));
});
test('anonymous and cross-site publishing never reach GitHub', async () => {
  const worker = createWorker({ github: { publish: () => assert.fail('must not publish') } });
  assert.equal((await worker.fetch(new Request(env.APP_ORIGIN + '/api/prices', { method: 'POST' }), env)).status, 401);
  assert.equal((await worker.fetch(await request('/api/prices', { method: 'POST', headers: { Origin: 'https://evil.test', 'X-CSRF-Token': user.csrf } }), env)).status, 403);
});
test('API authenticates reads; returns secure, uncacheable responses', async () => {
  const worker = createWorker({ github: { read: async () => ({ prices, sha }) } });
  const res = await worker.fetch(await request('/api/prices'), env);
  assert.equal(res.status, 200); assert.equal((await res.json()).prices.visual, prices.visual);
  assert.equal(res.headers.get('Cache-Control'), 'no-store'); assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.equal((await worker.fetch(new Request(env.APP_ORIGIN + '/api/prices'), env)).status, 401);
});
test('oversized or malformed updates are rejected before publishing', async () => {
  const worker = createWorker({ github: { publish: () => assert.fail('must not publish') } });
  const headers = { Origin: env.APP_ORIGIN, 'X-CSRF-Token': user.csrf, 'Content-Type': 'application/json' };
  assert.equal((await worker.fetch(await request('/api/prices', { method: 'POST', headers, body: 'x'.repeat(17000) }), env)).status, 413);
  assert.equal((await worker.fetch(await request('/api/prices', { method: 'POST', headers, body: 'not json' }), env)).status, 400);
});
test('publisher writes only pricing data and uses GitHub optimistic concurrency', async () => {
  const git = new GitHub(env); git.read = async () => ({ prices, sha }); let called = false;
  git.request = async (path, options) => {
    called = true; assert.equal(path, '/repos/paulb00th/kona-hydrostatic-testing/contents/data/prices.json');
    const body = JSON.parse(options.body); assert.equal(body.sha, sha); assert.equal(body.branch, 'main');
    const updated = JSON.parse(atob(body.content)); assert.equal(updated.visual, prices.visual + 100);
    assert.deepEqual(Object.keys(updated).sort(), Object.keys(prices).sort());
    return { commit: { sha: 'b'.repeat(40) }, content: { sha: 'c'.repeat(40) } };
  };
  const result = await git.publish({ sha, prices: { ...prices, visual: prices.visual + 100 } }, user.email);
  assert.ok(called); assert.equal(result.commit, 'b'.repeat(40));
  called = false;
  await assert.rejects(git.publish({ sha: 'd'.repeat(40), prices }, user.email), { status: 409 }); assert.equal(called, false);
  await assert.rejects(git.publish({ sha, prices }, user.email), { status: 400 }); assert.equal(called, false);
});
test('publication status follows the exact commit and deployment workflow', async () => {
  const git = new GitHub(env); git.request = async path => {
    assert.match(path, /workflows\/deploy.yml\/runs\?head_sha=/);
    return { workflow_runs: [{ id: 1, head_sha: sha, status: 'completed', conclusion: 'success' }] };
  };
  assert.equal((await git.status(sha)).state, 'published');
  git.request = async () => ({ workflow_runs: [{ head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'success' }] });
  assert.equal((await git.status(sha)).state, 'pending');
  git.request = async () => ({ workflow_runs: [{ id: 2, head_sha: sha, status: 'completed', conclusion: 'cancelled' }] });
  assert.equal((await git.status(sha)).state, 'failed');
});

test('GitHub App uses its own signed JWT and repo-scoped installation token', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privatePem = pair.privateKey.export({ type: 'pkcs1', format: 'pem' });
  const appEnv = { ...env, GITHUB_APP_PRIVATE_KEY: privatePem, GITHUB_APP_ID: '98765' };
  let calls = 0;
  const git = new GitHub(appEnv, async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.github.com/app/installations/456/access_tokens');
    const jwt = options.headers.Authorization.slice(7);
    const { payload } = await jwtVerify(jwt, pair.publicKey, { algorithms: ['RS256'], issuer: appEnv.GITHUB_APP_ID });
    assert.ok(payload.exp - payload.iat <= 600);
    assert.deepEqual(JSON.parse(options.body), { repositories: ['kona-hydrostatic-testing'], permissions: { contents: 'write', actions: 'read' } });
    return Response.json({ token: 'installation-test-token', expires_at: new Date(Date.now() + 3600000).toISOString() });
  });
  assert.equal(await git.token(), 'installation-test-token');
  assert.equal(await git.token(), 'installation-test-token');
  assert.equal(calls, 1);
});
test('a race after the preflight read is rejected by GitHub SHA validation', async () => {
  const git = new GitHub(env, async () => new Response('{}', {status:409}));
  git.read = async () => ({ prices, sha }); git.token = async () => 'test-token';
  await assert.rejects(git.publish({ sha, prices: { ...prices, visual: 1750 } }, user.email), { status: 409 });
});

test('default GitHub transport calls fetch without binding it to the client', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async function () {
    assert.ok(this === undefined || this === globalThis, 'Worker fetch requires the global receiver');
    return Response.json({ ok: true });
  };
  try {
    assert.deepEqual(await new GitHub(env).request('/test', {}, 'test-token'), { ok: true });
  } finally { globalThis.fetch = originalFetch; }
});
