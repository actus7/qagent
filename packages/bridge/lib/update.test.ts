import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { BridgeError } from './protocol';
import { installedVersion, isNewer, updateExtension, type UpdateOptions } from './update';

const keys = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');

function release(version: string, files: Record<string, string> = {}, key = keys.privateKey) {
  const all = { 'manifest.json': JSON.stringify({ version }), ...files };
  const encoded = Object.entries(all).map(([path, text]) => [path, Buffer.from(text).toString('base64')]);
  const bytes = gzipSync(JSON.stringify(Object.fromEntries(encoded)));
  const payload = JSON.stringify({ version, sha256: createHash('sha256').update(bytes).digest('hex') });
  const signature = sign(null, Buffer.from(payload), key).toString('base64');
  return { bytes, text: JSON.stringify({ payload, signature }) };
}

describe('updateExtension', () => {
  let server: Server;
  let baseUrl = '';
  let dir = '';
  let served = release('1.0.0');
  let downloads = 0;

  before(async () => {
    server = createServer((req, res) => {
      const isPackage = req.url?.endsWith('.gz') === true;
      if (isPackage) downloads += 1;
      res.end(isPackage ? served.bytes : served.text);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise(resolve => server.close(resolve)));
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), 'qagent-update-')), 'extension');
    downloads = 0;
  });
  afterEach(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

  const notConnected: UpdateOptions['request'] = async () => {
    throw new BridgeError('EXTENSION_NOT_CONNECTED', 'no extension');
  };
  const run = (request = notConnected) => updateExtension({ dir, request, baseUrl, publicKey: keys.publicKey });

  it('installs the first copy, then replaces it and removes the files that are gone', async () => {
    served = release('1.0.0', { 'assets/old-1.js': 'old', '_locales/en/messages.json': '{}' });
    assert.deepEqual(await run(), { state: 'updated', version: '1.0.0', reloaded: false });
    served = release('1.0.1', { 'assets/new-2.js': 'new', '_locales/en/messages.json': '{"a":1}' });
    assert.equal((await run()).state, 'updated');
    assert.equal(installedVersion(dir), '1.0.1');
    assert.equal(readFileSync(join(dir, 'assets/new-2.js'), 'utf8'), 'new');
    assert.equal(existsSync(join(dir, 'assets/old-1.js')), false);
  });

  it('downloads nothing when the copy is as new or newer', async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'manifest.json'), '{"version":"1.10.0"}');
    served = release('1.9.9');
    assert.deepEqual(await run(), { state: 'current', version: '1.10.0', reloaded: false });
    assert.equal(downloads, 0);
  });

  it('refuses a release that another key signed, a package that was swapped and a path that leaves the folder', async () => {
    served = release('2.0.0', {}, other.privateKey);
    await assert.rejects(run(), /not signed/);
    served = { text: release('2.0.0').text, bytes: release('2.0.0', { 'evil.js': 'x' }).bytes };
    await assert.rejects(run(), /does not match/);
    for (const path of ['../evil.js', 'a/../../evil.js', 'C:/evil.js', '/evil.js', 'a\\..\\evil.js']) {
      served = release('2.0.0', { [path]: 'x' });
      await assert.rejects(run(), /unsafe path/, path);
    }
    assert.equal(existsSync(dir), false);
  });

  it('leaves an extension in use alone, and reloads it once it is free', async () => {
    served = release('3.0.0');
    await run();
    served = release('3.0.1');
    let canReload = false;
    const asked: string[] = [];
    const extension: UpdateOptions['request'] = async method => {
      asked.push(method);
      return method === 'get_status' ? { extensionVersion: '3.0.0', canReload } : { reloading: true };
    };
    assert.deepEqual(await run(extension), { state: 'waiting', version: '3.0.1', reloaded: false });
    assert.equal(installedVersion(dir), '3.0.0');
    assert.equal(downloads, 1);

    canReload = true;
    assert.deepEqual(await run(extension), { state: 'updated', version: '3.0.1', reloaded: true });
    // A copy loaded from elsewhere still has the old version: it is not reloaded at every check.
    assert.equal((await run(extension)).reloaded, false);
    assert.equal(asked.filter(method => method === 'reload_extension').length, 1);
  });

  it('never reloads a store copy, and waits when the extension does not answer', async () => {
    served = release('4.0.0');
    const store: UpdateOptions['request'] = async method => {
      assert.equal(method, 'get_status');
      return { extensionVersion: '3.9.0' };
    };
    assert.deepEqual(await run(store), { state: 'updated', version: '4.0.0', reloaded: false });
    served = release('4.0.1');
    const silent = async () => {
      throw new Error('TIMEOUT: no answer');
    };
    await assert.rejects(run(silent), /TIMEOUT/);
    assert.equal(installedVersion(dir), '4.0.0');
  });
});

it('compares versions by number', () => {
  assert.equal(isNewer('0.10.0', '0.9.9'), true);
  assert.equal(isNewer('0.3.6', '0.3.6'), false);
  assert.equal(isNewer('0.3.5', '0.3.6'), false);
});
