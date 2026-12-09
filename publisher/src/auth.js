import { SignJWT, jwtVerify, createRemoteJWKSet } from 'jose';
import { HttpError } from './prices.js';
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const encoder = new TextEncoder();
export const SESSION_COOKIE = '__Host-kona-session';
export const FLOW_COOKIE = '__Host-kona-login';
export const random = () => crypto.randomUUID() + crypto.randomUUID();
export function cookie(name, value, seconds) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
}
export function readCookie(request, name) {
  return (request.headers.get('Cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
}
function key(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new HttpError(503, 'The editor is not configured yet.');
  return encoder.encode(env.SESSION_SECRET);
}
export async function sign(payload, env, purpose, duration) {
  return new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuer(env.APP_ORIGIN)
    .setAudience(purpose).setIssuedAt().setExpirationTime(duration).sign(key(env));
}
export async function verify(token, env, purpose) {
  if (!token) throw new HttpError(401, 'Please sign in to continue.');
  try {
    return (await jwtVerify(token, key(env), { algorithms: ['HS256'], issuer: env.APP_ORIGIN, audience: purpose })).payload;
  } catch { throw new HttpError(401, 'Your sign-in has expired. Please sign in again.'); }
}
export function isAllowed(email, env) {
  return typeof email === 'string' && (env.ALLOWED_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean).includes(email.toLowerCase());
}
export async function session(request, env) {
  const user = await verify(readCookie(request, SESSION_COOKIE), env, 'session');
  if (!isAllowed(user.email, env)) throw new HttpError(403, 'This account does not have access to the price editor.');
  return user;
}
export function checkMutation(request, env, user) {
  if (request.headers.get('Origin') !== env.APP_ORIGIN || !user.csrf || request.headers.get('X-CSRF-Token') !== user.csrf) {
    throw new HttpError(403, 'Please reload the editor before making changes.');
  }
}
export async function startLogin(env) {
  const flow = { state: random(), nonce: random(), verifier: random() };
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(flow.verifier)));
  const challenge = btoa(String.fromCharCode(...hash)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: env.APP_ORIGIN + '/auth/callback',
    response_type: 'code', scope: 'openid email', state: flow.state, nonce: flow.nonce,
    code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' }).toString();
  return new Response(null, { status: 302, headers: { Location: url.href, 'Set-Cookie': cookie(FLOW_COOKIE, await sign(flow, env, 'login', '10m'), 600) } });
}
export async function finishLogin(request, env, dependencies = {}) {
  const url = new URL(request.url);
  const flow = await verify(readCookie(request, FLOW_COOKIE), env, 'login');
  if (!url.searchParams.get('state') || url.searchParams.get('state') !== flow.state || !url.searchParams.get('code')) {
    throw new HttpError(400, 'Sign-in was cancelled or expired. Please start again.');
  }
  const result = await (dependencies.fetch || fetch)('https://oauth2.googleapis.com/token', {
    method: 'POST', signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ code: url.searchParams.get('code'), client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: env.APP_ORIGIN + '/auth/callback',
      grant_type: 'authorization_code', code_verifier: flow.verifier })
  });
  if (!result.ok) throw new HttpError(401, 'Google sign-in could not be completed. Please try again.');
  const tokens = await result.json();
  const { payload } = await (dependencies.verifyGoogle || jwtVerify)(tokens.id_token, googleKeys, {
    algorithms: ['RS256'], issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: env.GOOGLE_CLIENT_ID
  });
  if (!payload.sub || payload.nonce !== flow.nonce || payload.email_verified !== true || !isAllowed(payload.email, env)) {
    throw new HttpError(403, 'This Google account does not have access. Please sign in with your approved account.');
  }
  const token = await sign({ sub: payload.sub, email: payload.email.toLowerCase(), csrf: random() }, env, 'session', '1h');
  const headers = new Headers({ Location: '/' });
  headers.append('Set-Cookie', cookie(SESSION_COOKIE, token, 3600));
  headers.append('Set-Cookie', cookie(FLOW_COOKIE, '', 0));
  return new Response(null, { status: 302, headers });
}
