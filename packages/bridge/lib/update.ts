// Keeps an unpacked copy of the extension up to date from the GitHub releases, without the Chrome Web Store.
// The copy lives in <state dir>/extension and is loaded once by hand; updates start when that folder exists.
// Only Node built-ins here: scripts/package-local.mjs loads this file as it is to check what it has just signed.
import { createHash, verify, type KeyLike } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const RELEASE_URL = 'https://github.com/actus7/qagent/releases/latest/download';
export const RELEASE_FILE = 'update.json';
export const PACKAGE_FILE = 'qagent-extension.json.gz';
/** Only packages signed by the release workflow are installed: they skip the review of the store. */
export const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEATsQn9ZY3ptLxhpESoaxRNafhi0LFE0Haugd3guUgYJk=
-----END PUBLIC KEY-----`;

const FETCH_TIMEOUT_MS = 120_000;
const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 30 * 60_000;
const SAFE_PATH = /^[\w@-][\w@.-]*(?:\/[\w@-][\w@.-]*)*$/;
const NOT_CONNECTED: ReadonlySet<string> = new Set(['EXTENSION_NOT_CONNECTED', 'DAEMON_UNREACHABLE']);
const VERSION = /^\d+\.\d+\.\d+$/;

interface Release {
  version: string;
  /** Of the package file, so the signature covers it too. */
  sha256: string;
}

/** What get_status answers. `canReload` is there only for a copy this module keeps up to date. */
interface ExtensionStatus {
  extensionVersion?: string;
  canReload?: boolean;
}

export interface UpdateOptions {
  /** Folder of the unpacked extension. */
  dir: string;
  /** Asks the connected extension. Rejects when there is none. */
  request: (method: 'get_status' | 'reload_extension') => Promise<unknown>;
  baseUrl?: string;
  publicKey?: KeyLike;
}

export interface UpdateResult {
  /** waiting: a newer version is there, but the extension is in use now. */
  state: 'current' | 'waiting' | 'updated';
  version: string;
  reloaded: boolean;
}

export const extensionDirIn = (stateDir: string): string => join(stateDir, 'extension');

/** Version of the copy in `dir`, or null when there is none. */
export function installedVersion(dir: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { version?: unknown };
    return typeof version === 'string' && VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map(text => text.split('.').map(Number));
  const at = a.findIndex((part, i) => part !== b[i]);
  return at !== -1 && a[at] > b[at];
}

/** The release that update.json announces. Throws unless `publicKey` signed it. */
export function readRelease(text: string, publicKey: KeyLike = RELEASE_PUBLIC_KEY): Release {
  const { payload, signature } = JSON.parse(text) as { payload?: unknown; signature?: unknown };
  if (typeof payload !== 'string' || typeof signature !== 'string') throw new Error('update.json is malformed');
  if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('update.json is not signed by the QAgent release key');
  }
  const { version, sha256 } = JSON.parse(payload) as Partial<Release>;
  if (typeof version !== 'string' || !VERSION.test(version) || typeof sha256 !== 'string') {
    throw new Error('update.json has no valid version');
  }
  return { version, sha256 };
}

/** The files of a package, by path. Throws unless it is the one the signed release names. */
export function unpack(bytes: Buffer, release: Release): Map<string, Buffer> {
  if (createHash('sha256').update(bytes).digest('hex') !== release.sha256) {
    throw new Error('The package does not match the signed release');
  }
  const json = gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED_BYTES }).toString('utf8');
  const files = new Map(
    Object.entries(JSON.parse(json) as Record<string, string>).map(([path, content]) => {
      if (!SAFE_PATH.test(path)) throw new Error(`The package has an unsafe path: ${path}`);
      return [path, Buffer.from(content, 'base64')];
    }),
  );
  const manifest = JSON.parse(files.get('manifest.json')?.toString('utf8') ?? '{}') as { version?: unknown };
  if (manifest.version !== release.version) throw new Error('The package has another version than the release');
  return files;
}

/** Replaces the copy. The manifest goes last, so an interrupted run still has the old version and is done again. */
function installFiles(dir: string, files: Map<string, Buffer>): void {
  const write = (path: string, content: Buffer) => {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  for (const [path, content] of files) if (path !== 'manifest.json') write(path, content);
  write('manifest.json', files.get('manifest.json') as Buffer);
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !files.has(relative(dir, path).split(sep).join('/'))) rmSync(path);
  }
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  if (Number(response.headers.get('content-length')) > MAX_PACKAGE_BYTES) throw new Error(`${url} is too large`);
  return Buffer.from(await response.arrayBuffer());
}

// A copy loaded from another folder keeps its version after a reload: it is not reloaded again and again.
let reloadedFor = '';

/**
 * Installs the latest release into `dir` when it is newer, and reloads the extension that runs from there. An
 * extension in use is left alone: the next check tries again.
 */
export async function updateExtension(options: UpdateOptions): Promise<UpdateResult> {
  const { dir, request, baseUrl = RELEASE_URL, publicKey } = options;
  // No extension connected (the browser may be closed): the files can change, the next start reads them. Any other
  // failure says nothing about who is using it, so the update waits for the next check.
  const status = async () => {
    try {
      return ((await request('get_status')) ?? {}) as ExtensionStatus;
    } catch (error) {
      if (NOT_CONNECTED.has((error as { code?: string }).code ?? '')) return {};
      throw error;
    }
  };
  const installed = installedVersion(dir);
  const release = readRelease((await download(`${baseUrl}/${RELEASE_FILE}`)).toString('utf8'), publicKey);
  const hasUpdate = installed === null || isNewer(release.version, installed);
  const version = hasUpdate ? release.version : installed;
  const waiting: UpdateResult = { state: 'waiting', version, reloaded: false };

  if (hasUpdate) {
    if ((await status()).canReload === false) return waiting;
    const files = unpack(await download(`${baseUrl}/${PACKAGE_FILE}`), release);
    // Asked again: the download took a while.
    if ((await status()).canReload === false) return waiting;
    installFiles(dir, files);
  }

  const state = hasUpdate ? 'updated' : 'current';
  const running = await status();
  if (running.canReload === undefined || running.extensionVersion === version || reloadedFor === version) {
    return { state, version, reloaded: false };
  }
  if (!running.canReload) return waiting;
  const { reloading } = ((await request('reload_extension')) ?? {}) as { reloading?: boolean };
  if (!reloading) return waiting;
  reloadedFor = version;
  return { state: 'updated', version, reloaded: true };
}

/** Checks from time to time while the daemon runs. Without a copy in `dir` nothing is downloaded. */
export function startAutoUpdate(options: UpdateOptions, log: (line: string) => void): void {
  const check = async () => {
    if (!existsSync(join(options.dir, 'manifest.json'))) return;
    try {
      const { state, version, reloaded } = await updateExtension(options);
      if (state === 'updated') log(`extension updated to ${version}${reloaded ? ' and reloaded' : ''}`);
    } catch (error) {
      log(`extension update failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  setTimeout(() => void check(), FIRST_CHECK_MS).unref();
  setInterval(() => void check(), CHECK_EVERY_MS).unref();
}
