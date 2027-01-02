import { t } from '@extension/i18n';
import BrowserContext from './context';
import type { BrowserPageLike } from './types';
import { sleep } from './util';
import { isAutomatableWebUrl } from './web-page';

// A tab a click just opened has no URL until its first navigation commits.
const TAB_COMMIT_TIMEOUT_MS = 3000;
const TAB_COMMIT_POLL_MS = 50;

/** The tab once its first navigation committed, or as it is after a short wait. */
async function committedTab(tabId: number): Promise<chrome.tabs.Tab> {
  const deadline = Date.now() + TAB_COMMIT_TIMEOUT_MS;
  let tab = await chrome.tabs.get(tabId);
  // A page opened through about:blank already names where it is going; a plain about:blank popup is not waited for
  while ((!tab.url || (tab.url === 'about:blank' && tab.pendingUrl)) && Date.now() < deadline) {
    await sleep(TAB_COMMIT_POLL_MS);
    tab = await chrome.tabs.get(tabId);
  }
  return tab;
}

/** Only explicitly selected tabs and tabs created by this task are exposed to the agent. */
export default class ScopedBrowserContext extends BrowserContext {
  private allowedTabs = new Set<number>();
  private readonly onTabCreated = (tab: chrome.tabs.Tab) => {
    if (tab.id !== undefined && tab.openerTabId !== undefined && this.allowedTabs.has(tab.openerTabId)) {
      this.allowedTabs.add(tab.id);
    }
  };

  // Popups opened with rel=noopener or window.open may carry no openerTabId; webNavigation still names the source tab.
  private readonly onNavigationTarget = (details: { sourceTabId: number; tabId: number }) => {
    if (this.allowedTabs.has(details.sourceTabId)) this.allowedTabs.add(details.tabId);
  };

  // A tab the user closed leaves the scope, so switching tabs does not keep trying it
  private readonly onTabRemoved = (tabId: number) => {
    this.allowedTabs.delete(tabId);
  };

  setAllowedTabs(tabIds: number[]): void {
    this.allowedTabs = new Set(tabIds);
    chrome.tabs.onCreated?.removeListener(this.onTabCreated);
    chrome.tabs.onCreated?.addListener(this.onTabCreated);
    chrome.tabs.onRemoved?.removeListener(this.onTabRemoved);
    chrome.tabs.onRemoved?.addListener(this.onTabRemoved);
    chrome.webNavigation?.onCreatedNavigationTarget?.removeListener(this.onNavigationTarget);
    chrome.webNavigation?.onCreatedNavigationTarget?.addListener(this.onNavigationTarget);
  }

  private async assertTabAllowed(tabId: number): Promise<void> {
    if (!this.allowedTabs.has(tabId)) throw new Error(t('act_errors_tabNotInTask', [String(tabId)]));
    const tab = await committedTab(tabId);
    // ponytail: capability check, not a policy — the debugger cannot attach to chrome:// and similar pages
    if (!isAutomatableWebUrl(tab.url)) throw new Error(t('act_errors_tabNotAutomatable'));
  }

  override async getCurrentPage(): Promise<BrowserPageLike> {
    if (this.currentTabId === null) throw new Error(t('act_errors_noTabSelected'));
    try {
      await this.assertTabAllowed(this.currentTabId);
    } catch {
      // The current tab was closed or blocked: continue on another tab in scope instead of failing every step
      await this.switchToFirstUsableTab();
    }
    return super.getCurrentPage();
  }

  private async switchToFirstUsableTab(): Promise<void> {
    for (const tabId of this.allowedTabs) {
      try {
        await this.switchTab(tabId);
        return;
      } catch {
        // closed or not allowed anymore, try the next one
      }
    }
    throw new Error(t('act_errors_noUsableTab'));
  }

  override async switchTab(tabId: number): Promise<BrowserPageLike> {
    await this.assertTabAllowed(tabId);
    return super.switchTab(tabId);
  }

  override async closeTab(tabId: number): Promise<void> {
    await this.assertTabAllowed(tabId);
    await super.closeTab(tabId);
    this.allowedTabs.delete(tabId);
  }

  override async openTab(url: string): Promise<BrowserPageLike> {
    // Parent implementation attaches only the newly created tab.
    const page = await super.openTab(url);
    this.allowedTabs.add(page.tabId);
    return page;
  }

  override async getTabInfos() {
    const tabs = await super.getTabInfos();
    return tabs.filter(tab => this.allowedTabs.has(tab.id));
  }

  override async getAllTabIds(): Promise<Set<number>> {
    return new Set((await this.getTabInfos()).map(tab => tab.id));
  }

  override async cleanup(): Promise<void> {
    // The user may have closed the current tab; cleanup must never open or attach another tab.
    chrome.tabs.onCreated?.removeListener(this.onTabCreated);
    chrome.tabs.onRemoved?.removeListener(this.onTabRemoved);
    chrome.webNavigation?.onCreatedNavigationTarget?.removeListener(this.onNavigationTarget);
    await super.cleanup();
  }
}
