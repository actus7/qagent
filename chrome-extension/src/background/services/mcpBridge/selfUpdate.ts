// The unpacked copy that the qagent daemon keeps up to date (packages/bridge/lib/update.ts). The daemon replaces the
// files and asks for a reload; only the extension knows whether that would interrupt someone.
import { isWatching } from '../monitor-logic';
import { listMonitors } from '../monitors';
import { workflowRecorder } from '../workflowRecording';

// An MCP client thinks between two calls, and a reload would drop the element refs it works with.
const CLIENT_QUIET_MS = 5 * 60_000;
// Long enough for the answer to leave through the socket that the reload closes.
const RELOAD_DELAY_MS = 200;
const PAGE_CONTEXTS = new Set<string>(['TAB', 'POPUP', 'SIDE_PANEL']);

let lastClientCall = 0;

/** Called for each task or action of an MCP client. */
export function noteClientCall(): void {
  lastClientCall = Date.now();
}

/** Set by scripts/package-local.mjs. A store copy, or a build loaded by hand, is never reloaded from outside. */
const isUpdatedByDaemon = () => chrome.runtime.getManifest().version_name?.endsWith(' local') === true;

/** Whether a reload would interrupt nobody. Undefined for a copy the daemon does not update. */
export async function canReload(isBusy: boolean): Promise<boolean | undefined> {
  if (!isUpdatedByDaemon()) return undefined;
  if (isBusy || Date.now() - lastClientCall < CLIENT_QUIET_MS) return false;
  // Reloading closes the panel and the options page, and forgets the monitors and a recording.
  const [contexts, monitors, recording] = await Promise.all([
    chrome.runtime.getContexts({}),
    listMonitors(),
    workflowRecorder.snapshot(),
  ]);
  const isOpen = contexts.some(context => PAGE_CONTEXTS.has(context.contextType));
  return !isOpen && !monitors.some(isWatching) && recording.status === 'idle';
}

export async function reloadWhenIdle(isBusy: boolean): Promise<{ reloading: boolean }> {
  const reloading = (await canReload(isBusy)) === true;
  if (reloading) setTimeout(() => chrome.runtime.reload(), RELOAD_DELAY_MS);
  return { reloading };
}
