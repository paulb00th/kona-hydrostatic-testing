import { catalog, HttpError } from './prices.js';
import { session, checkMutation, startLogin, finishLogin, cookie, SESSION_COOKIE, FLOW_COOKIE } from './auth.js';
import { GitHub } from './github.js';
const json = (value, status = 200) => Response.json(value, { status });
function configured(env) {
  const names = ['APP_ORIGIN','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','SESSION_SECRET','ALLOWED_EMAILS',
    'GITHUB_APP_ID','GITHUB_INSTALLATION_ID','GITHUB_APP_PRIVATE_KEY','GITHUB_OWNER','GITHUB_REPO','GITHUB_BRANCH'];
  if (names.some(name => !env[name] || env[name].includes('REPLACE-WITH')) || !env.APP_ORIGIN.startsWith('https://')) {
    throw new HttpError(503, 'The editor is awaiting account setup. Please contact Paul.');
  }
}
async function readBody(request) {
  if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) throw new HttpError(415, 'Expected a price update.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Missing price update.');
  let length = 0; const chunks = [];
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    length += value.byteLength;
    if (length > 16384) { await reader.cancel(); throw new HttpError(413, 'The price update is too large.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new HttpError(400, 'Invalid price update.'); }
}
export function createWorker(dependencies = {}) {
  return { async fetch(request, env) {
    const path = new URL(request.url).pathname;
    let response;
    try {
      if (path.startsWith('/auth/') || path.startsWith('/api/')) {
        configured(env);
        if (new URL(request.url).origin !== env.APP_ORIGIN) throw new HttpError(403, 'Use the configured editor address.');
        if (path === '/auth/login' && request.method === 'GET') response = await startLogin(env);
        else if (path === '/auth/callback' && request.method === 'GET') response = await finishLogin(request, env, dependencies);
        else {
          const user = await session(request, env);
          const github = dependencies.github || new GitHub(env);
          if (request.method === 'POST') checkMutation(request, env, user);
          if (path === '/api/session' && request.method === 'GET') response = json({ email: user.email, csrf: user.csrf });
          else if (path === '/api/prices' && request.method === 'GET') response = json({ ...await github.read(), catalog });
          else if (path === '/api/prices' && request.method === 'POST') response = json(await github.publish(await readBody(request), user.email));
          else if (path === '/api/status' && request.method === 'GET') response = json(await github.status(new URL(request.url).searchParams.get('commit') || ''));
          else if (path === '/auth/logout' && request.method === 'POST') response = new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0) } });
          else throw new HttpError(404, 'Not found.');
        }
      } else if (request.method === 'GET' || request.method === 'HEAD') response = await env.ASSETS.fetch(request);
      else throw new HttpError(405, 'Method not allowed.');
    } catch (error) {
      const message = error instanceof HttpError ? error.message : 'The request could not be completed. Reload prices before retrying, or contact Paul.';
      if (path === '/auth/callback') {
        response = new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign-in unsuccessful</title><link rel="stylesheet" href="/style.css"><main><h1>Sign-in unsuccessful</h1><p>${message}</p><a href="/auth/login">Try signing in again</a></main></html>`, { status: error.status || 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': cookie(FLOW_COOKIE, '', 0) } });
      } else response = json({ error: message }, error.status || 500);
    }
    const result = new Response(response.body, response);
    result.headers.set('Cache-Control', 'no-store');
    result.headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    result.headers.set('X-Content-Type-Options', 'nosniff');
    result.headers.set('Referrer-Policy', 'no-referrer');
    result.headers.set('X-Frame-Options', 'DENY');
    result.headers.set('X-Robots-Tag', 'noindex, nofollow');
    result.headers.set('Strict-Transport-Security', 'max-age=31536000');
    return result;
  }};
}
export default createWorker();
