# Kona price editor

A private browser editor hosted with a Cloudflare Worker. The public Hugo site stays on GitHub Pages. Tim signs in with Google, changes existing prices, reviews them and publishes. The Worker commits only `data/prices.json` through a GitHub App; the existing GitHub Actions workflow rebuilds the site.

## What is implemented

- All 22 existing table prices (including classes), plus three monetary amounts in the regulator explanation. The three-stage labor total is calculated from the per-stage labor price. The approximate service price remains a separate estimate.
- Amounts stored as integer US cents. Names, sections, qualifiers, discounts and descriptions cannot be edited in this version.
- Google authorization-code login with state, nonce, PKCE and verified ID-token signatures, issuer, audience and email. Only approved emails are allowed.
- Secure HttpOnly same-site cookies, one-hour sessions, CSRF and Origin checks on writes, no browser-stored access tokens and no cross-origin API access.
- GitHub App installation tokens restricted to the configured repository. The app needs Contents read/write and Actions read; the service itself restricts writes to the price file.
- File SHA checks and GitHub's atomic update checks prevent overwriting concurrent changes. A network failure requires reloading before retrying.
- Deployment status follows the exact commit through `deploy.yml`. A successful save is distinguished from a successful deployment.
- No database. Allowed emails are checked on every request, so removing an editor revokes access on their next request. Signing out clears the browser cookie; rotating SESSION_SECRET invalidates all sessions.

## Local checks

Use Node 22.12 or newer (Node 22 LTS recommended). From this directory:

```sh
npm ci
npm test
npm run check
npx playwright install chromium
npm run test:browser
```

Backend tests use fake credentials and mocked GitHub/Google responses, including locally signed Google-shaped tokens. Browser tests intercept API calls: they cannot publish live prices. `npm run check` bundles the Worker without deploying. These checks do not replace the live login/publish acceptance checks below.

To inspect the unauthenticated editor locally, use `npm run dev`. Unconfigured API routes fail closed. There is intentionally no production login bypass. The authenticated UI is exercised by the browser tests.

## One-time setup

### 1. Cloudflare Worker and address

Use the Cloudflare account that will own this service. Finish account 2FA first. From this directory:

```sh
npx wrangler login
npm run deploy
```

The initial deployment can use the placeholder variables: it shows the editor shell but refuses API access until configuration is complete. Record the HTTPS address Wrangler prints. Set `APP_ORIGIN` in `wrangler.jsonc` to that exact origin, **without a trailing slash**. Start with the provided `workers.dev` address for setup. Cloudflare recommends a custom domain for production; that can be arranged separately without moving the public site from GitHub Pages. Do not change the existing email DNS records.

### 2. Google Cloud project and OAuth client

1. Create/select the **Kona Price Editor** project in Google Cloud Console.
2. Open Google Auth Platform (or APIs & Services → OAuth consent screen) and configure the app branding, support email and developer contact. Use **External** audience because Tim uses Gmail.
3. While the app is in Testing, add `time2dive3@gmail.com` as a test user. Add Paul's chosen Google account too if he will test it. Test-user access and the Worker's allowlist are separate requirements.
4. Create an OAuth client of type **Web application**.
5. Add the authorised redirect URI: `https://YOUR-EDITOR-HOST/auth/callback`. It must exactly match `APP_ORIGIN` plus `/auth/callback`.
6. Set `GOOGLE_CLIENT_ID` in `wrangler.jsonc`. Store the client secret using the secret command below.
7. The app requests only `openid email`; it does not request Gmail, Drive or Sheets access. Before handing it over, complete Google's production publishing/branding requirements shown in the console. Host any required privacy policy at a stable public address. Review the Google project's support/contact settings with the owner.

No paid Google compute service is used. Google Cloud is used to register the sign-in client.

### 3. Dedicated GitHub App

In GitHub → Settings → Developer settings → GitHub Apps → New GitHub App:

- Name: **Kona Price Publisher** (append an owner suffix if the name is taken).
- Homepage: the editor's HTTPS origin.
- Disable the webhook: this implementation polls deployment status.
- Do not enable user OAuth requests or device flow. No user callback URL is needed for this app; Google handles user sign-in.
- Repository permissions: **Contents: Read and write**, **Actions: Read-only**. Metadata read is automatic. No administration, workflow-editing or organisation permissions are needed.
- Install only on the owning account, selecting **only** `kona-hydrostatic-testing`.
- Record the App ID and installation ID (the numeric ID in the installation settings URL). Set `GITHUB_APP_ID` and `GITHUB_INSTALLATION_ID` in `wrangler.jsonc`.
- Generate a private key and store its complete PEM content as `GITHUB_APP_PRIVATE_KEY`. Both GitHub's RSA PKCS#1 format and PKCS#8 are accepted.

No personal GitHub token/password is used by the deployed publisher. The account that registers the app still owns and administers it. The installation token is limited to the repo, not a particular file; price-file restrictions are enforced by this service. Existing branch protection must allow the app to commit; do not disable protections automatically. If review is required, a PR-based publication flow will need to be added.

### 4. Secrets and allowed editors

Use Wrangler's hidden interactive prompts or Cloudflare's secret fields. Never put secret values in `wrangler.jsonc`, source files, screenshots or chat.

```sh
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GITHUB_APP_PRIVATE_KEY
npx wrangler secret put SESSION_SECRET
```

Generate SESSION_SECRET with a password manager: use at least 32 random characters (64 recommended). The GitHub private key prompt needs the entire PEM, including BEGIN/END lines. Alternatively use `wrangler secret put GITHUB_APP_PRIVATE_KEY < /absolute/path/to/downloaded-key.pem` in your terminal. Do not commit the key.

`ALLOWED_EMAILS` starts as `time2dive3@gmail.com`. Add other approved Google emails separated by commas. Match the actual Google account email, not a forwarding alias. Commit IDs and the approving email are recorded in the Git commit history, which is public if the repository is public.

Confirm the repo and branch variables. Redeploy after changing config/code:

```sh
npm run deploy
```

Manage ordinary configuration in `wrangler.jsonc` so it survives deployments. Manage secrets through Cloudflare. The `.gitignore` excludes local `.dev.vars`, `.env`, PEM keys, dependencies and build files.

### 5. Publish the website's data migration first

Commit and push the new `data/prices.json`, price shortcode, pricing/classes page changes, publisher code and workflows. Wait for the existing website deployment to pass before using the editor. Until then the live site does not read the new data file.

The Worker is deployed separately from the Hugo site; the GitHub workflow does not deploy the Worker or hold Cloudflare credentials. Price changes do not require redeploying the Worker. Changes to the fixed catalog or code do.

### 6. Live acceptance checks

- Confirm an approved Google account can sign in, and an unapproved account is rejected.
- Test in Tim's actual browser; an obsolete Windows/browser combination may not support Google sign-in or the editor's JavaScript.
- Confirm all current amounts and the class prices load correctly.
- With the owner, publish an agreed real price change. Verify the commit is attributed to the app, the expected price alone changes, and deployment status reaches Published.
- Open the public pricing/classes page and confirm the amount. If using a temporary test amount, agree it first and restore it immediately afterward; avoid silently changing public prices merely to test.
- Use two tabs to confirm a stale edit is rejected instead of overwriting the first tab.
- Confirm sign-out and re-login. Bookmark the editor URL for Tim.
- Check Cloudflare CPU usage, particularly cold login/key verification, against the free plan's limit. A local dry run does not measure production billing/CPU limits.

## Day-to-day use and recovery

Tim: sign in → edit amounts → Review changes → Publish prices. Keep the page open until publishing finishes. If a save reports a network problem, reload saved prices to see whether the commit succeeded before trying again. If deployment fails, prices are saved in Git but the last successful website remains live; contact Paul.

Paul: inspect the GitHub deployment workflow for failures. Revert a pricing commit to restore earlier amounts; the normal build publishes the rollback. If another deployment supersedes/cancels Tim's, inspect the latest successful deployment rather than assuming his prices were lost. Do not repeatedly resubmit identical prices.

To remove access, remove the email from ALLOWED_EMAILS and redeploy. To revoke all sessions, rotate SESSION_SECRET. To revoke GitHub access, suspend/uninstall the app or rotate its private key. No personal account password needs to change.

## References

- [Cloudflare Workers setup](https://developers.cloudflare.com/workers/get-started/guide/)
- [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Google OpenID Connect setup](https://developers.google.com/identity/openid-connect/openid-connect)
- [GitHub App installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)
