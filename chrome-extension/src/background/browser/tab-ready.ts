import { sleep } from './util';
import { isAutomatableWebUrl } from './web-page';

const TAB_POLL_MS = 100;

/**
 * Resolves once the tab shows its new document with the DOM ready, or after `timeoutMs` (a slow page is not a failure).
 * It does not wait for the `load` event, which one stuck image can hold back. Rejects when the tab no longer exists.
 */
export async function waitForTabReady(tabId: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    // pendingUrl means the navigation has not committed yet, so the tab still shows the previous document
    if (!tab.pendingUrl) {
      if (tab.status === 'complete') return;
      if (isAutomatableWebUrl(tab.url) && (await isDocumentReady(tabId, deadline - Date.now()))) return;
    }
    await sleep(TAB_POLL_MS);
  }
}

/** Chrome runs an injected script at document_idle, so an answer means the DOM is ready. */
async function isDocumentReady(tabId: number, timeoutMs: number): Promise<boolean> {
  const probe = chrome.scripting.executeScript({ target: { tabId }, func: () => document.readyState }).then(
    () => true,
    // The document was replaced or refuses scripts: look at the tab again
    () => false,
  );
  return Promise.race([probe, sleep(timeoutMs).then(() => false)]);
}
