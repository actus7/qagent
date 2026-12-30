const OPTIONS_URL = chrome.runtime.getURL('options/index.html');

/** Opens the options page on one of its tabs, reusing an options page that is already open. */
export async function openOptions(tab: 'models' | 'schedules'): Promise<void> {
  const url = `${OPTIONS_URL}#${tab}`;
  const [openTab] = await chrome.tabs.query({ url: `${OPTIONS_URL}*` });
  if (openTab?.id === undefined) {
    await chrome.tabs.create({ url });
    return;
  }
  await chrome.tabs.update(openTab.id, { url, active: true });
  await chrome.windows.update(openTab.windowId, { focused: true });
}
