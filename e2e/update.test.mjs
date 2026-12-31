// The copy that the daemon keeps up to date: a real Chromium loads one version, the updater swaps the files and the
// extension comes back with the next one. Uses its own signing key and a local server instead of GitHub.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { PACKAGE_FILE, QAgentMcpBridge, updateExtension } from '../packages/bridge/dist/lib/index.js';

const DIST = path.resolve(import.meta.dirname, '..', 'dist');
const keys = generateKeyPairSync('ed25519');

function release(version) {
  const files = {};
  for (const entry of readdirSync(DIST, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) files[path.relative(DIST, file).split(path.sep).join('/')] = readFileSync(file);
  }
  const manifest = { ...JSON.parse(files['manifest.json']), version, version_name: `${version} local` };
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  const encoded = Object.entries(files).map(([name, data]) => [name, data.toString('base64')]);
  const bytes = gzipSync(JSON.stringify(Object.fromEntries(encoded)), { level: 1 });
  const payload = JSON.stringify({ version, sha256: createHash('sha256').update(bytes).digest('hex') });
  const signature = sign(null, Buffer.from(payload), keys.privateKey).toString('base64');
  return { bytes, text: JSON.stringify({ payload, signature }) };
}

async function until(check, what) {
  const deadline = Date.now() + 45_000;
  for (;;) {
    const value = await Promise.resolve(check()).catch(() => undefined);
    if (value) return value;
    assert.ok(Date.now() < deadline, `timed out: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

it(
  'swaps the running extension for a new version, but not while its options page is open',
  { timeout: 180_000 },
  async () => {
    let served = release('0.0.1');
    const server = http.createServer((req, res) =>
      res.end(req.url.endsWith(PACKAGE_FILE) ? served.bytes : served.text),
    );
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const home = mkdtempSync(path.join(tmpdir(), 'qagent-e2e-update-'));
    const dir = path.join(home, 'extension');
    const token = randomBytes(32).toString('hex');
    const bridge = new QAgentMcpBridge({ token, port: 0 });
    await bridge.start();
    const update = () =>
      updateExtension({
        dir,
        request: method => bridge.request(method, {}),
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        publicKey: keys.publicKey,
      });
    let context;
    try {
      assert.equal((await update()).state, 'updated');
      context = await chromium.launchPersistentContext('', {
        channel: 'chromium',
        headless: !process.env.E2E_HEADED,
        args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
      });
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      // As in a browser where the folder was loaded by hand: Chrome reads the folder again only in developer mode.
      const extensions = await context.newPage();
      await extensions.goto('chrome://extensions');
      await extensions.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
      await extensions.close();
      const options = await context.newPage();
      await options.goto(`chrome-extension://${new URL(worker.url()).host}/options/index.html`);
      await options.evaluate(settings => chrome.storage.local.set({ 'mcp-bridge-settings': settings }), {
        enabled: true,
        host: '127.0.0.1',
        port: Number(new URL(bridge.getAddress()).port),
        token,
        cliAgent: 'off',
      });
      const version = async () => (await bridge.request('get_status', {})).extensionVersion;
      assert.equal(await until(version, 'first connection'), '0.0.1');

      served = release('0.0.2');
      assert.equal((await update()).state, 'waiting');
      assert.equal(await version(), '0.0.1');

      await options.close();
      const result = await until(async () => {
        const outcome = await update();
        return outcome.state === 'updated' && outcome;
      }, 'the extension to be free');
      assert.deepEqual(result, { state: 'updated', version: '0.0.2', reloaded: true });
      // The settings survive: the new version connects by itself with the same token.
      await until(async () => (await version()) === '0.0.2', 'the new version to connect');
      assert.equal((await update()).state, 'current');
    } finally {
      await context?.close();
      await bridge.stop();
      server.close();
      rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
