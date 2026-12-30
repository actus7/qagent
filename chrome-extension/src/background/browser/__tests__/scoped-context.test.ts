import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('webextension-polyfill', () => ({}));
vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
import BrowserContext from '../context';
import ScopedBrowserContext from '../scoped-context';
import type { BrowserPageLike } from '../types';

describe('native task tab scope', () => {
  const tabs = [
    { id: 1, url: 'https://one.example.com', title: 'Selected' },
    { id: 2, url: 'https://private.example.com', title: 'Not selected' },
    { id: 3, url: 'https://blocked.example.com', title: 'Blocked' },
  ];
  beforeEach(() => {
    vi.stubGlobal('chrome', {
      tabs: { query: vi.fn(async () => tabs), get: vi.fn(async (id: number) => tabs.find(tab => tab.id === id)) },
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reveals only the selected tabs', async () => {
    const context = new ScopedBrowserContext({});
    context.setAllowedTabs([1, 3]);
    expect((await context.getTabInfos()).map(tab => tab.id)).toEqual([1, 3]);
    expect([...(await context.getAllTabIds())]).toEqual([1, 3]);
  });

  it('blocks switching to or closing an unselected tab before any browser action', async () => {
    const switchTab = vi.spyOn(BrowserContext.prototype, 'switchTab');
    const closeTab = vi.spyOn(BrowserContext.prototype, 'closeTab');
    const context = new ScopedBrowserContext({});
    context.setAllowedTabs([1]);
    await expect(context.switchTab(2)).rejects.toThrow('act_errors_tabNotInTask');
    await expect(context.closeTab(2)).rejects.toThrow('act_errors_tabNotInTask');
    expect(switchTab).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
  });

  it('adds a newly created tab to the task scope', async () => {
    vi.spyOn(BrowserContext.prototype, 'openTab').mockResolvedValue({ tabId: 2 } as BrowserPageLike);
    const context = new ScopedBrowserContext({});
    context.setAllowedTabs([1]);
    await context.openTab(tabs[1].url);
    expect([...(await context.getAllTabIds())]).toEqual([1, 2]);
  });

  it('adds a popup opened from a task tab even without an opener id (rel=noopener, window.open)', async () => {
    let onTarget: (details: { sourceTabId: number; tabId: number }) => void = () => {};
    const listener = { addListener: vi.fn(cb => (onTarget = cb)), removeListener: vi.fn() };
    vi.stubGlobal('chrome', { ...chrome, webNavigation: { onCreatedNavigationTarget: listener } });
    const context = new ScopedBrowserContext({});
    context.setAllowedTabs([1]);

    onTarget({ sourceTabId: 1, tabId: 2 });
    onTarget({ sourceTabId: 3, tabId: 4 });

    expect([...(await context.getAllTabIds())]).toEqual([1, 2]);
  });

  it('waits for a tab that was just opened to have an address before it switches there', async () => {
    const switchTab = vi.spyOn(BrowserContext.prototype, 'switchTab').mockResolvedValue({} as BrowserPageLike);
    const get = vi
      .fn()
      .mockResolvedValueOnce({ id: 4, url: '', pendingUrl: 'https://new.example.com' })
      .mockResolvedValue({ id: 4, url: 'https://new.example.com' });
    vi.stubGlobal('chrome', { tabs: { get } });
    const context = new ScopedBrowserContext({});
    context.setAllowedTabs([4]);

    await context.switchTab(4);

    expect(switchTab).toHaveBeenCalledWith(4);
  });

  it('refuses a blank popup at once', async () => {
    const get = vi.fn(async () => ({ id: 4, url: 'about:blank' }));
    vi.stubGlobal('chrome', { tabs: { get } });
    const context = new ScopedBrowserContext({});
    context.setAllowedTabs([4]);

    await expect(context.switchTab(4)).rejects.toThrow('act_errors_tabNotAutomatable');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('does not attach a debugger or open a replacement tab during cleanup', async () => {
    const getPage = vi.spyOn(BrowserContext.prototype, 'getCurrentPage');
    const context = new ScopedBrowserContext({});
    await context.cleanup();
    expect(getPage).not.toHaveBeenCalled();
    expect(chrome.tabs.get).not.toHaveBeenCalled();
  });
});
