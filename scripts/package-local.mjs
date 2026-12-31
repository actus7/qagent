// Packs dist/ for the copies that the qagent daemon keeps up to date (packages/bridge/lib/update.ts) and signs it.
// The private key comes from RELEASE_SIGNING_KEY (CI) or ~/.qagent/release-signing-key.pem. Never from the repo.
// Usage, after pnpm build: node scripts/package-local.mjs   -> dist-release/
import { createHash, sign } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { PACKAGE_FILE, readRelease, RELEASE_FILE, unpack } from '../packages/bridge/lib/update.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const OUT = join(ROOT, 'dist-release');
const KEY_FILE = join(homedir(), '.qagent', 'release-signing-key.pem');

const files = {};
for (const entry of readdirSync(DIST, { recursive: true, withFileTypes: true })) {
  const path = join(entry.parentPath, entry.name);
  if (entry.isFile() && !path.endsWith('.map')) {
    files[relative(DIST, path).split(sep).join('/')] = readFileSync(path);
  }
}
const manifest = JSON.parse(files['manifest.json'].toString('utf8'));
// The extension offers to be reloaded only with this name (services/mcpBridge/selfUpdate.ts).
files['manifest.json'] = Buffer.from(
  JSON.stringify({ ...manifest, version_name: `${manifest.version} local` }, null, 2),
);

const bytes = gzipSync(
  JSON.stringify(Object.fromEntries(Object.entries(files).map(([path, data]) => [path, data.toString('base64')]))),
  { level: 9 },
);
const payload = JSON.stringify({
  version: manifest.version,
  sha256: createHash('sha256').update(bytes).digest('hex'),
});
const key = process.env.RELEASE_SIGNING_KEY || readFileSync(KEY_FILE, 'utf8');
const release = JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), key).toString('base64') });
// Read back as the daemon does: a key that does not match the published one must fail here, not on the users' side.
unpack(bytes, readRelease(release));

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, PACKAGE_FILE), bytes);
writeFileSync(join(OUT, RELEASE_FILE), release);
console.log(`${OUT}: ${manifest.version}, ${Object.keys(files).length} files, ${Math.round(bytes.length / 1024)} KB`);
