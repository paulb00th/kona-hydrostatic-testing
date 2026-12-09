import { SignJWT, importPKCS8 } from 'jose';
import { createPrivateKey } from 'node:crypto';
import { HttpError, PRICE_PATH, validatePrices, validateSubmission } from './prices.js';
let cached;
export class GitHub {
  constructor(env, transport = (...args) => fetch(...args)) { this.env = env; this.transport = transport; }
  async token() {
    const e = this.env;
    const cacheKey = `${e.GITHUB_APP_ID}:${e.GITHUB_INSTALLATION_ID}:${e.GITHUB_OWNER}:${e.GITHUB_REPO}`;
    if (cached?.key === cacheKey && cached.expires > Date.now() + 60000) return cached.token;
    const pem = createPrivateKey(e.GITHUB_APP_PRIVATE_KEY).export({ type: 'pkcs8', format: 'pem' });
    const privateKey = await importPKCS8(pem, 'RS256');
    const now = Math.floor(Date.now() / 1000);
    const jwt = await new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setIssuer(e.GITHUB_APP_ID)
      .setIssuedAt(now - 60).setExpirationTime(now + 540).sign(privateKey);
    const response = await this.request(`/app/installations/${e.GITHUB_INSTALLATION_ID}/access_tokens`, {
      method: 'POST', body: JSON.stringify({ repositories: [e.GITHUB_REPO], permissions: { contents: 'write', actions: 'read' } })
    }, jwt);
    cached = { key: cacheKey, token: response.token, expires: Date.parse(response.expires_at) };
    return cached.token;
  }
  async request(path, options = {}, token) {
    const response = await this.transport('https://api.github.com' + path, {
      ...options, signal: AbortSignal.timeout(15000), headers: { Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token || await this.token()}`, 'User-Agent': 'Kona-Price-Publisher',
        'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' }
    });
    if (response.status === 409 || response.status === 422) throw new HttpError(409, 'Prices changed since you opened the editor. Reload prices and review your changes again.');
    if (!response.ok) throw new HttpError(502, 'GitHub could not complete this request. Reload prices before retrying; a previous save may have succeeded.');
    return response.json();
  }
  get repoPath() { return `/repos/${encodeURIComponent(this.env.GITHUB_OWNER)}/${encodeURIComponent(this.env.GITHUB_REPO)}`; }
  async read() {
    const file = await this.request(`${this.repoPath}/contents/${PRICE_PATH}?ref=${encodeURIComponent(this.env.GITHUB_BRANCH)}`);
    if (file.encoding !== 'base64') throw new HttpError(502, 'The pricing file could not be read.');
    return { sha: file.sha, prices: validatePrices(JSON.parse(atob(file.content.replace(/\s/g, '')))) };
  }
  async publish(body, email) {
    const update = validateSubmission(body);
    const current = await this.read();
    if (current.sha !== update.sha) throw new HttpError(409, 'Prices changed since you opened the editor. Reload prices and review your changes again.');
    const changes = Object.keys(update.prices).filter(id => update.prices[id] !== current.prices[id]);
    if (!changes.length) throw new HttpError(400, 'There are no price changes to publish.');
    const result = await this.request(`${this.repoPath}/contents/${PRICE_PATH}`, {
      method: 'PUT', body: JSON.stringify({ branch: this.env.GITHUB_BRANCH, sha: current.sha,
        message: `Update ${changes.length} price${changes.length === 1 ? '' : 's'} via price editor\n\nApproved by: ${email}`,
        content: btoa(JSON.stringify(update.prices, null, 2) + '\n') })
    });
    return { commit: result.commit.sha, sha: result.content.sha, prices: update.prices };
  }
  async status(sha) {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new HttpError(400, 'Invalid publishing reference.');
    const result = await this.request(`${this.repoPath}/actions/workflows/deploy.yml/runs?head_sha=${sha}&branch=${encodeURIComponent(this.env.GITHUB_BRANCH)}&event=push&per_page=10`);
    const runs = result.workflow_runs.filter(run => run.head_sha === sha).sort((a,b) => b.id - a.id);
    if (!runs.length) return { state: 'pending' };
    const run = runs[0];
    return { state: run.status === 'completed' ? (run.conclusion === 'success' ? 'published' : 'failed') : 'pending', conclusion: run.conclusion };
  }
}
