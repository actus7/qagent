// Uploads a package (the newest dist-zip/*.zip unless one is named) to the Chrome Web Store and submits it for review.
// In CI the credentials are CWS_PUBLISHER_ID, CWS_EXTENSION_ID and CWS_SERVICE_ACCOUNT (the JSON key of a service account
// listed in the Developer Dashboard > Account). Locally they come from ~/.qagent/cws.json: { publisherId, extensionId,
// serviceAccount }, or the OAuth client that scripts/cws-auth.mjs saves there. Never from the repo.
// API: https://developer.chrome.com/docs/webstore/using-api
// Usage: node scripts/publish-cws.mjs [package.zip] [--upload-only]
import { createSign } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ZIP_DIR = join(ROOT, 'dist-zip');
const CONFIG_FILE = join(homedir(), '.qagent', 'cws.json');
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://chromewebstore.googleapis.com';
const UPLOAD_POLL_MS = 5_000;
const UPLOAD_LIMIT_MS = 5 * 60_000;
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';

function credentials() {
  const { CWS_PUBLISHER_ID, CWS_EXTENSION_ID, CWS_SERVICE_ACCOUNT } = process.env;
  if (CWS_SERVICE_ACCOUNT) {
    return {
      publisherId: CWS_PUBLISHER_ID,
      extensionId: CWS_EXTENSION_ID,
      serviceAccount: JSON.parse(CWS_SERVICE_ACCOUNT),
    };
  }
  return existsSync(CONFIG_FILE) ? JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) : {};
}
const saved = credentials();
if (!saved.publisherId || !saved.extensionId || !(saved.serviceAccount || saved.refreshToken)) {
  console.error(`No store credentials in ${CONFIG_FILE} or in the environment (see the top of this script).`);
  process.exit(1);
}
const isUploadOnly = process.argv.includes('--upload-only');

function newestZip() {
  const zips = readdirSync(ZIP_DIR)
    .filter(name => name.endsWith('.zip'))
    .map(name => ({ path: join(ZIP_DIR, name), mtime: statSync(join(ZIP_DIR, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (zips.length === 0) throw new Error(`No zip in ${ZIP_DIR}: run pnpm zip first`);
  return zips[0].path;
}

/** The signed request a service account exchanges for an access token. */
function serviceAccountAssertion({ client_email: iss, private_key: key }) {
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { iss, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 };
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')}`;
}

async function accessToken() {
  const grant = saved.serviceAccount
    ? {
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: serviceAccountAssertion(saved.serviceAccount),
      }
    : {
        grant_type: 'refresh_token',
        client_id: saved.clientId,
        client_secret: saved.clientSecret,
        refresh_token: saved.refreshToken,
      };
  const response = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams(grant) });
  const body = await response.json();
  // The error body names the OAuth error only; it never carries the secrets sent.
  if (!response.ok) throw new Error(`OAuth token request failed (${response.status}): ${body.error ?? 'unknown'}`);
  return body.access_token;
}

async function call(method, path, token, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    body,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${JSON.stringify(json)}`);
  return json;
}

const zip = process.argv.slice(2).find(arg => arg.endsWith('.zip')) ?? newestZip();
console.log(`Uploading ${zip}`);
const token = await accessToken();
const item = `publishers/${encodeURIComponent(saved.publisherId)}/items/${encodeURIComponent(saved.extensionId)}`;

const upload = await call('POST', `/upload/v2/${item}:upload`, token, readFileSync(zip));
let state = upload.uploadState;
const deadline = Date.now() + UPLOAD_LIMIT_MS;
// The reference names this value both ways.
while ((state === 'IN_PROGRESS' || state === 'UPLOAD_IN_PROGRESS') && Date.now() < deadline) {
  await new Promise(resolve => setTimeout(resolve, UPLOAD_POLL_MS));
  state = (await call('GET', `/v2/${item}:fetchStatus`, token)).lastAsyncUploadState;
}
if (state !== 'SUCCEEDED') {
  console.error(`Upload was not accepted (${state}):`, JSON.stringify(upload));
  process.exit(1);
}
console.log('Upload accepted.');

if (isUploadOnly) {
  console.log('Upload only: submit it for review from the Developer Dashboard.');
} else {
  const published = await call('POST', `/v2/${item}:publish`, token);
  console.log(`Submitted for review: ${JSON.stringify(published)}`);
}
