// The browser lets no extension touch these, whatever its permissions.
const STORE_PAGES = [
  'https://chromewebstore.google.com',
  'https://chrome.google.com/webstore',
  'https://microsoftedge.microsoft.com/addons',
];

/**
 * Whether a tab URL is a page QAgent can attach to and draw on: plain http(s), but not an extension store or its dashboard.
 * Chrome's own pages (chrome://, the new tab page) and extension pages refuse debugger attachment and content scripts.
 */
export function isAutomatableWebUrl(url: string | undefined): boolean {
  const lower = url?.trim().toLowerCase() ?? '';
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return false;
  return !STORE_PAGES.some(store => lower.startsWith(store));
}
