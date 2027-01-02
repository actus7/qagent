import { version as builtVersion } from '../../package.json';

const ATTEMPT_KEY = 'stale-worker-reload';

/**
 * When the files of an unpacked copy change while the browser is closed, Chrome starts it with the new manifest but
 * with the old worker from its cache. Only a reload brings the new code. It is tried once per version, so a copy that
 * stays stale does not reload for ever.
 */
export async function reloadStaleWorker(built: string = builtVersion): Promise<void> {
  const { version } = chrome.runtime.getManifest();
  if (version === built) return;
  if ((await chrome.storage.local.get(ATTEMPT_KEY))[ATTEMPT_KEY] === version) return;
  await chrome.storage.local.set({ [ATTEMPT_KEY]: version });
  chrome.runtime.reload();
}
