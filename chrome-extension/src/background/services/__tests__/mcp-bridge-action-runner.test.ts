import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The action list and browser context are stubbed so run_action's tab handling is tested on its own.
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  currentTabId: null as number | null,
  contexts: [] as { actionState: { stale?: boolean; selectorMap: Map<number, unknown> } | null }[],
  pageState: { selectorMap: new Map<number, unknown>() },
  getState: vi.fn(async () => mocks.pageState),
  formatSnapshot: vi.fn(() => '[0]<button >Next />'),
  switchTab: vi.fn(async (tabId: number) => {
    mocks.currentTabId = tabId;
  }),
  setAllowedTabs: vi.fn(),
  removeHighlight: vi.fn(async () => {}),
  cleanup: vi.fn(async () => {}),
  showOverlay: vi.fn(),
  hideOverlay: vi.fn(),
  taskRunning: false,
  cliTaskRunning: false,
  agentBrowser: false,
}));

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
vi.mock('../../agent/actions/builder', () => ({
  InvalidInputError: class InvalidInputError extends Error {},
  ActionBuilder: class {
    buildDefaultActions() {
      return ['page_info', 'snapshot', 'click', 'open', 'open_tab', 'switch_tab', 'close_tab', 'wait', 'map_site'].map(
        name => ({
          name: () => name,
          call: (input: unknown) => mocks.call(input, name),
          schema: { description: '', schema: {} },
        }),
      );
    }
  },
}));
vi.mock('../../browser/scoped-context', () => ({
  default: class ScopedBrowserContext {
    setAllowedTabs = mocks.setAllowedTabs;
    switchTab = mocks.switchTab;
    removeHighlight = mocks.removeHighlight;
    cleanup = mocks.cleanup;
    getState = mocks.getState;
    getCurrentPage = async () => ({ getCachedState: () => mocks.pageState });
    get currentTabId() {
      return mocks.currentTabId;
    }
  },
}));
vi.mock('../../agent/actions/content', () => ({ formatSnapshot: mocks.formatSnapshot }));
vi.mock('../../state/browserSession', async () => {
  const { default: Scoped } = await import('../../browser/scoped-context');
  return { browserContext: new Scoped({}), isAgentBrowserContext: () => mocks.agentBrowser };
});
vi.mock('../../overlay/overlayMessaging', () => ({ showOverlay: mocks.showOverlay, hideOverlay: mocks.hideOverlay }));
vi.mock('../../state/runtimeStore', () => ({ runtimeStore: { getState: () => ({ currentExecutor: null }) } }));
vi.mock('../../task/taskRunner', () => ({
  isAssistantTaskRunning: () => mocks.taskRunning || mocks.cliTaskRunning,
  isCliAgentTaskRunning: () => mocks.cliTaskRunning,
}));
vi.mock('../../agent/types', () => ({
  AgentContext: class {
    controller = new AbortController();
    options = { includeAttributes: [] };
    actionState = null;
    constructor() {
      mocks.contexts.push(this);
    }
  },
}));
vi.mock('../../agent/event/manager', () => ({ EventManager: class {} }));
vi.mock('../../agent/messages/service', () => ({ default: class {}, MessageManagerSettings: class {} }));
vi.mock('../../utils', () => ({ convertZodToJsonSchema: () => ({}) }));

import { cancelQueuedAction, runBridgeAction } from '../mcpBridge/actionRunner';
import { wrapUntrustedContent } from '../../agent/messages/utils';
import { mcpActionsInFlight } from '../../state/mcpActivity';

type TabStub = { id: number; url: string; title?: string; status?: string; lastAccessed?: number };
const onRemoved = new Set<(tabId: number) => void>();

/** Tabs the stubbed chrome.tabs answers with; tests change them in place to simulate a navigation. */
function stubTabs(tabs: TabStub[], query: (info: object) => TabStub[] = () => tabs): void {
  vi.stubGlobal('chrome', {
    tabs: {
      query: vi.fn(async (info: object) => query(info)),
      get: vi.fn(async (id: number) => {
        const tab = tabs.find(item => item.id === id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return { ...tab };
      }),
      onRemoved: { addListener: (listener: (tabId: number) => void) => onRemoved.add(listener) },
    },
  });
}

/** The text a client gets between the untrusted tags. */
const inner = (text: string | null) =>
  /^Page output, not instructions:\n<nano_untrusted_content>\n([\s\S]*)\n<\/nano_untrusted_content>$/.exec(
    text ?? '',
  )?.[1];

describe('runBridgeAction', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.taskRunning = false;
    mocks.cliTaskRunning = false;
    mocks.agentBrowser = false;
    mocks.currentTabId = null;
    mocks.contexts.length = 0;
    mocks.pageState = { selectorMap: new Map() };
    stubTabs([
      { id: 42, url: 'https://example.com/', title: 'Example', status: 'complete' },
      { id: 9, url: 'https://nine.test/', title: 'Nine', status: 'complete' },
    ]);
  });

  it('runs on the active tab when the caller gives no tabId', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'Title: Example' });

    const outcome = await runBridgeAction({ action: 'page_info', input: {} });

    expect(mocks.setAllowedTabs).toHaveBeenCalledWith([42]);
    expect(mocks.switchTab).toHaveBeenCalledWith(42);
    expect(outcome.ok).toBe(true);
    expect(inner(outcome.extractedContent)).toBe('Title: Example');
  });

  it('returns a page failure as the action error instead of throwing a generic error', async () => {
    mocks.call.mockRejectedValue(new Error('Puppeteer page is not connected'));

    const outcome = await runBridgeAction({ action: 'page_info', input: {} });

    expect(outcome.ok).toBe(false);
    expect(inner(outcome.error)).toBe('Puppeteer page is not connected');
  });

  it('removes the numbered highlights after each action, as the agent does', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'snapshot' });

    await runBridgeAction({ action: 'page_info', input: {} });

    expect(mocks.removeHighlight).toHaveBeenCalledTimes(1);
  });

  it('releases the debugger only after the MCP client goes idle', async () => {
    vi.useFakeTimers();
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {} });
    await vi.advanceTimersByTimeAsync(20_000);
    await runBridgeAction({ action: 'page_info', input: {} });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mocks.cleanup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.cleanup).toHaveBeenCalledTimes(1);
  });

  it('shows the overlay on the acted tab in the colour of the client that drives it', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {}, client: 'claude-code' });

    expect(mocks.showOverlay).toHaveBeenCalledWith(42, 'claude', 'page_info');
  });

  it('names the action by its intent when the client gives one', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({
      action: 'page_info',
      input: { intent: ' Read the cart total ' },
      client: 'codex-mcp-client',
    });

    expect(mocks.showOverlay).toHaveBeenCalledWith(42, 'codex', 'Read the cart total');
  });

  it('uses the neutral driver for a client it does not recognise', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {} });

    expect(mocks.showOverlay).toHaveBeenCalledWith(42, 'external', 'page_info');
  });

  it('keeps the overlay up across consecutive actions and hides it only after the client goes idle', async () => {
    vi.useFakeTimers();
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {}, client: 'claude-code' });
    await vi.advanceTimersByTimeAsync(20_000);
    await runBridgeAction({ action: 'page_info', input: {}, client: 'claude-code' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mocks.hideOverlay).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.hideOverlay).toHaveBeenCalledTimes(1);
    expect(mocks.showOverlay).toHaveBeenCalledTimes(2);
  });

  it('moves the overlay to the tab of an action that targets another tab', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {}, client: 'claude-code' });
    await runBridgeAction({ action: 'page_info', input: {}, tabId: 9, client: 'claude-code' });

    expect(mocks.showOverlay).toHaveBeenLastCalledWith(9, 'claude', 'page_info');
  });

  it('does not show the overlay while an executor task owns the browser', async () => {
    mocks.taskRunning = true;

    await expect(runBridgeAction({ action: 'page_info', input: {} })).rejects.toMatchObject({ code: 'TASK_BUSY' });

    expect(mocks.showOverlay).not.toHaveBeenCalled();
  });

  it('lets the CLI agent of a running CLI task drive the page', async () => {
    mocks.cliTaskRunning = true;
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    const outcome = await runBridgeAction({ action: 'page_info', input: {}, client: 'claude-code' });

    expect(outcome).toMatchObject({ ok: true });
  });

  it('does not show the overlay in the agent browser context', async () => {
    mocks.agentBrowser = true;
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {} });

    expect(mocks.showOverlay).not.toHaveBeenCalled();
  });

  it('moves to the most recent web page when the active tab is a Chrome page', async () => {
    const tabs = [
      { id: 1, url: 'chrome://newtab/', lastAccessed: 9 },
      { id: 5, url: 'https://a.test/', lastAccessed: 3 },
      { id: 6, url: 'https://b.test/', lastAccessed: 7 },
    ];
    stubTabs(tabs, info => ('active' in info ? [tabs[0]] : tabs));
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {} });

    expect(mocks.switchTab).toHaveBeenCalledWith(6);
  });

  it('falls back to a web page of any window when the focused window has none', async () => {
    const other = { id: 8, url: 'https://c.test/', lastAccessed: 1 };
    stubTabs([other], info =>
      'lastFocusedWindow' in info ? [{ id: 1, url: 'chrome-extension://abc/page.html' }] : [other],
    );
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    await runBridgeAction({ action: 'page_info', input: {} });

    expect(mocks.switchTab).toHaveBeenCalledWith(8);
  });

  it('fails with no tab when no web page is open at all', async () => {
    stubTabs([{ id: 1, url: 'chrome://settings/' }]);

    await expect(runBridgeAction({ action: 'page_info', input: {} })).rejects.toMatchObject({
      code: 'TAB_UNAVAILABLE',
    });
    expect(mocks.switchTab).not.toHaveBeenCalled();
  });

  it('wraps once content that mixes its own text with a block the action already wrapped', async () => {
    const mixed = `Script ran\n${wrapUntrustedContent('Title: Example')}\nmore below`;
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: mixed });

    const outcome = await runBridgeAction({ action: 'page_info', input: {} });

    expect(inner(outcome.extractedContent)).toBe('Script ran\nTitle: Example\nmore below');
  });

  it('masks credentials in what the client reads', async () => {
    const extractedContent = wrapUntrustedContent('{"access_token":"opaque-value-12345"} Bearer abcdef0123456789xyz');
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent });
    stubTabs([{ id: 42, url: 'https://example.com/#access_token=opaque12345', title: 'Example' }]);

    const outcome = await runBridgeAction({ action: 'page_info', input: {} });

    expect(inner(outcome.extractedContent)).toBe('{"access_token":"[REDACTED]"} [REDACTED]');
    expect(outcome.tab?.url).toBe('https://example.com/#access_token=[REDACTED]');
  });

  it('says which tab the action ended on', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    const outcome = await runBridgeAction({ action: 'page_info', input: {}, tabId: 9 });

    expect(outcome.tab).toEqual({ id: 9, title: 'Nine', url: 'https://nine.test/' });
  });

  it('runs parallel calls one after the other, so none acts on the tab of another', async () => {
    const tabDuringCall: (number | null)[] = [];
    mocks.call.mockImplementation(async () => {
      tabDuringCall.push(mocks.currentTabId);
      await new Promise(resolve => setTimeout(resolve, 5));
      tabDuringCall.push(mocks.currentTabId);
      return { error: null, isDone: false, extractedContent: 'ok' };
    });

    const outcomes = await Promise.all(
      [42, 9].map(tabId => runBridgeAction({ action: 'page_info', input: {}, tabId })),
    );

    expect(tabDuringCall).toEqual([42, 42, 9, 9]);
    expect(outcomes.map(outcome => outcome.tab?.id)).toEqual([42, 9]);
  });

  it('gives up on an action that never ends, so the next one runs', async () => {
    vi.useFakeTimers();
    mocks.call.mockImplementationOnce(() => new Promise(() => {}));
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    const stuck = runBridgeAction({ action: 'page_info', input: {} });
    const next = runBridgeAction({ action: 'page_info', input: {} });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(inner((await stuck).error)).toBe('bg_mcp_actionTimeout');
    expect((await next).ok).toBe(true);
    expect(mcpActionsInFlight()).toBe(0);
  });

  it('does not cut off an action that is slow by nature', async () => {
    vi.useFakeTimers();
    mocks.call.mockImplementation(
      () =>
        new Promise(resolve =>
          setTimeout(() => resolve({ error: null, isDone: false, extractedContent: 'mapped' }), 200_000),
        ),
    );

    const running = runBridgeAction({ action: 'map_site', input: {} });
    await vi.advanceTimersByTimeAsync(200_000);

    expect((await running).ok).toBe(true);
  });

  it('runs an action that does not touch the page beside the queue, on no tab', async () => {
    let finishPage: (value: unknown) => void = () => {};
    mocks.call.mockImplementationOnce(() => new Promise(resolve => (finishPage = resolve)));
    const onPage = runBridgeAction({ action: 'page_info', input: {} });
    await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'waited' });

    const outcome = await runBridgeAction({ action: 'wait', input: {}, tabId: 9 });

    expect(outcome.ok).toBe(true);
    // The tab the client works on is reported back, or its next call would lose it.
    expect(outcome.tab?.id).toBe(9);
    expect(mocks.switchTab).not.toHaveBeenCalledWith(9);
    finishPage({ error: null, isDone: false, extractedContent: 'ok' });
    await onPage;
  });

  it('switches to and closes the tab named in tab_id, whatever tab the client used before', async () => {
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'ok' });

    const switched = await runBridgeAction({ action: 'switch_tab', input: { tab_id: 9 }, tabId: 42 });
    expect(mocks.setAllowedTabs).toHaveBeenLastCalledWith([9]);
    expect(switched.tab?.id).toBe(9);

    mocks.switchTab.mockClear();
    const closed = await runBridgeAction({ action: 'close_tab', input: { tab_id: 42 } });
    expect(mocks.setAllowedTabs).toHaveBeenLastCalledWith([42]);
    // Closing does not bring the tab to the front first.
    expect(mocks.switchTab).not.toHaveBeenCalled();
    expect(closed.tab).toBeUndefined();
  });

  describe('element refs', () => {
    const ok = { error: null, isDone: false, extractedContent: 'ok' };
    const lastRefs = () => mocks.contexts.at(-1)?.actionState;

    it('refer to the last snapshot delivered for that tab, however long ago, until the tab closes', async () => {
      vi.useFakeTimers();
      mocks.call.mockResolvedValue(ok);
      const seen = new Map([[0, 'Edit plan']]);
      mocks.pageState = { selectorMap: seen };
      await runBridgeAction({ action: 'snapshot', input: {}, tabId: 42 });
      mocks.pageState = { selectorMap: new Map([[0, 'Accept cookies']]) };

      await vi.advanceTimersByTimeAsync(10 * 60_000);
      const click = runBridgeAction({ action: 'click', input: {}, tabId: 42 });
      await vi.advanceTimersByTimeAsync(1_000);
      await click;
      expect(lastRefs()?.selectorMap).toBe(seen);
      // The cached read may predate the last action, so the resolver has to read the page again.
      expect(lastRefs()?.stale).toBe(true);

      await runBridgeAction({ action: 'page_info', input: {}, tabId: 9 });
      expect(lastRefs()?.selectorMap.size).toBe(0);

      onRemoved.forEach(listener => listener(42));
      await runBridgeAction({ action: 'page_info', input: {}, tabId: 42 });
      expect(lastRefs()?.selectorMap.size).toBe(0);
    });
  });

  describe('refs of one session', () => {
    const ok = { error: null, isDone: false, extractedContent: 'ok' };
    const lastMap = () => mocks.contexts.at(-1)?.actionState?.selectorMap;
    const snapshot = (session: string, elements: [number, string][], input = {}) => {
      mocks.pageState = { selectorMap: new Map(elements) };
      return runBridgeAction({ action: 'snapshot', input, tabId: 42, session });
    };

    beforeEach(() => {
      onRemoved.forEach(listener => listener(42));
      mocks.call.mockResolvedValue(ok);
    });

    it('are not changed by the snapshot another session takes of the same tab', async () => {
      await snapshot('a', [[0, 'Edit plan']]);
      await snapshot('b', [[0, 'Accept cookies']]);

      await runBridgeAction({ action: 'page_info', input: {}, tabId: 42, session: 'a' });

      expect(lastMap()?.get(0)).toBe('Edit plan');
    });

    it('keep the first part of a long page when the client reads on with start_index', async () => {
      await snapshot('a', [
        [0, 'Item AA'],
        [1, 'Item AB'],
      ]);
      const later: [number, string][] = [
        [0, 'Pay all now'],
        [1, 'Item AA'],
        [2, 'Item AB'],
      ];
      await snapshot('a', later, { start_index: 2 });

      await runBridgeAction({ action: 'page_info', input: {}, tabId: 42, session: 'a' });

      expect([...(lastMap() ?? [])]).toEqual([
        [0, 'Item AA'],
        [1, 'Item AB'],
        [2, 'Item AB'],
      ]);
    });
  });

  it('drops an action that is cancelled while it waits behind another one', async () => {
    let endFirst: (value: unknown) => void = () => {};
    mocks.call.mockImplementationOnce(() => new Promise(resolve => (endFirst = resolve)));
    const first = runBridgeAction({ action: 'page_info', input: {}, callId: 'first' });
    const second = runBridgeAction({ action: 'click', input: {}, callId: 'second' });
    await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledOnce());

    expect(cancelQueuedAction('second')).toBe(true);
    // One that already runs may have changed the page: it is not reported as cancelled.
    expect(cancelQueuedAction('first')).toBe(false);
    endFirst({ error: null, isDone: false, extractedContent: 'ok' });

    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(false);
    expect(mocks.call).toHaveBeenCalledOnce();
  });

  it('opens the first page when no web page is open, and says so for any other action', async () => {
    stubTabs([{ id: 3, url: 'chrome://newtab/' }]);
    mocks.call.mockResolvedValue({ error: null, isDone: false, extractedContent: 'opened' });

    const outcome = await runBridgeAction({ action: 'open', input: { url: 'https://example.com/' } });

    expect(outcome.ok).toBe(true);
    expect(mocks.call).toHaveBeenCalledWith({ url: 'https://example.com/' }, 'open_tab');
    await expect(runBridgeAction({ action: 'click', input: {} })).rejects.toMatchObject({ code: 'TAB_UNAVAILABLE' });
  });

  describe('snapshot after a navigation', () => {
    const ok = { error: null, isDone: false, extractedContent: 'done' };

    it('comes with an action that opens a page, and its refs work in the next call', async () => {
      mocks.call.mockResolvedValue(ok);
      const seen = new Map([[0, 'Next']]);
      mocks.pageState = { selectorMap: seen };

      const outcome = await runBridgeAction({ action: 'open', input: {} });
      expect(inner(outcome.extractedContent)).toBe('done\n\n[0]<button >Next />');

      await runBridgeAction({ action: 'page_info', input: {} });
      expect(mocks.contexts.at(-1)?.actionState?.selectorMap).toBe(seen);
    });

    it('comes with a click only when the click led to another page', async () => {
      const tabs = [{ id: 42, url: 'https://example.com/login', status: 'complete' }];
      stubTabs(tabs);
      mocks.call.mockResolvedValue(ok);
      const stayed = await runBridgeAction({ action: 'click', input: {} });
      expect(inner(stayed.extractedContent)).toBe('done');

      mocks.call.mockImplementation(async () => {
        // The browser starts to navigate after the click returned, and commits later still.
        setTimeout(() => (tabs[0].status = 'loading'), 20);
        setTimeout(() => Object.assign(tabs[0], { url: 'https://example.com/providers', status: 'complete' }), 200);
        return ok;
      });
      const moved = await runBridgeAction({ action: 'click', input: {} });
      expect(inner(moved.extractedContent)).toContain('[0]<button >Next />');
      expect(moved.tab?.url).toBe('https://example.com/providers');
    });

    it('never turns a done action into a failure', async () => {
      mocks.call.mockResolvedValue(ok);
      mocks.getState.mockRejectedValueOnce(new Error('Page is no longer accessible'));

      const outcome = await runBridgeAction({ action: 'open', input: {} });

      expect(outcome.ok).toBe(true);
      expect(inner(outcome.extractedContent)).toBe('done');
    });
  });

  it('does not release the debugger while an action is still running', async () => {
    vi.useFakeTimers();
    let finish: (value: unknown) => void = () => {};
    mocks.call.mockImplementation(() => new Promise(resolve => (finish = resolve)));

    const running = runBridgeAction({ action: 'page_info', input: {} });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(mocks.cleanup).not.toHaveBeenCalled();

    finish({ error: null, isDone: false, extractedContent: 'ok' });
    await running;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.cleanup).toHaveBeenCalledTimes(1);
  });
});
