// Runs browser actions outside an agent task (run_action) and lists them (list_actions). Both use the same
// Action objects as the agent, so the MCP tools and the agent cannot drift apart.
import { t } from '@extension/i18n';
import { AgentContext, type ActionResult } from '../../agent/types';
import { ActionBuilder, InvalidInputError } from '../../agent/actions/builder';
import type { Action } from '../../agent/actions/action';
import { formatSnapshot } from '../../agent/actions/content';
import { EventManager } from '../../agent/event/manager';
import MessageManager, { MessageManagerSettings } from '../../agent/messages/service';
import { rewrapUntrustedContent, untrustedInlineText } from '../../agent/messages/utils';
import type { DOMElementNode } from '../../browser/dom/views';
import { withTimeout } from '../../browser/page-script';
import { build_initial_state } from '../../browser/page-state';
import ScopedBrowserContext from '../../browser/scoped-context';
import { waitForTabReady } from '../../browser/tab-ready';
import { sleep } from '../../browser/util';
import { isAutomatableWebUrl } from '../../browser/web-page';
import { createLogger, redactSecrets } from '../../log';
import { convertZodToJsonSchema } from '../../utils';
import { browserContext, isAgentBrowserContext } from '../../state/browserSession';
import { beginMcpAction, endMcpAction, mcpActionsInFlight } from '../../state/mcpActivity';
import { isAssistantTaskRunning, isCliAgentTaskRunning } from '../../task/taskRunner';
import { driverForMcpClient } from '../../overlay/overlayDriver';
import { hideOverlay, showOverlay } from '../../overlay/overlayMessaging';
import { McpBridgeError, type RunActionParams } from './protocol';

const logger = createLogger('McpActions');

// Task control and host/agent-internal actions make no sense from an MCP client. The second group repeats another
// action (or, for title, URL and screenshot, returns nothing the result does not already carry), and every synonym
// costs the client context and a choice. The internal agent keeps them all.
const EXCLUDED_ACTIONS: ReadonlySet<string> = new Set([
  'done',
  'ask_user',
  'todo_write',
  'request_user_takeover',
  'list_mcp_tools',
  'call_mcp_tool',
  'list_plugins',
  'call_plugin_tool',
  'save_plugin',
  'shell_exec',
  'fs_read',
  'fs_write',
  'fs_list',
  'fs_search',
  'go_to_url',
  'go_back',
  'click_element',
  'input_text',
  'send_keys',
  'get_title',
  'get_url',
  'cache_content',
  'screenshot',
  'scroll_to_top',
  'scroll_to_bottom',
  'previous_page',
  'next_page',
]);

// These never touch the page: they run beside the queue, so a two-minute await_monitor holds nobody up.
const OFF_PAGE_ACTIONS: ReadonlySet<string> = new Set([
  'wait',
  'await_monitor',
  'monitor_status',
  'stop_monitor',
  'web_fetch',
  'list_downloads',
]);
// They take the tab they act on as tab_id, which wins over the tab of the previous call.
const TAB_ACTIONS: ReadonlySet<string> = new Set(['switch_tab', 'close_tab']);
// They can start without a web page: the page they open becomes the first one.
const NEEDS_NO_TAB: ReadonlySet<string> = new Set(['open', 'open_tab']);
// These always end on another page (or a fresh copy of it), even when the URL stays the same.
const NAVIGATION_ACTIONS: ReadonlySet<string> = new Set([
  'open',
  'open_tab',
  'back',
  'forward',
  'reload',
  'switch_tab',
]);

// An action that never settles is given up after this long, so the queue always moves. The slow ones call a model or
// chain many steps; their limit stays under the 10 minutes the daemon waits for run_action.
const ACTION_TIMEOUT_MS = 60_000;
const SLOW_ACTION_TIMEOUT_MS = 9 * 60_000;
const MAX_OWN_TIMEOUT_MS = 120_000;
const SLOW_ACTIONS: ReadonlySet<string> = new Set(['map_site', 'solve_captcha', 'run_workflow']);

// They may start a navigation and return before it does.
const INPUT_ACTIONS: ReadonlySet<string> = new Set(['click', 'click_at', 'press']);
// How long a click or key press gets to start a navigation, and that navigation to reach the new page.
const NAVIGATION_START_MS = 100;
const NAVIGATION_TIMEOUT_MS = 3_000;
const NAVIGATION_POLL_MS = 50;

const ATTACHED_SNAPSHOT_CHARS = 4_000;
const TAB_TITLE_MAX_CHARS = 200;
const TAB_URL_MAX_CHARS = 1_000;

// After this long without MCP actions the debugger is released, so Chrome's "is debugging this browser" bar goes away,
// and the page overlay goes with it.
const IDLE_DETACH_MS = 30_000;
// The timer only runs when no MCP action is in flight, so a slow action is never detached mid-way.
let idleDetachTimer: ReturnType<typeof setTimeout> | null = null;

function cancelIdleDetach(): void {
  if (idleDetachTimer) clearTimeout(idleDetachTimer);
  idleDetachTimer = null;
}

function scheduleIdleDetach(): void {
  cancelIdleDetach();
  idleDetachTimer = setTimeout(() => {
    idleDetachTimer = null;
    // A task that started meanwhile owns the browser context and the overlay now; its own end runs the cleanup.
    if (mcpActionsInFlight() > 0 || isAssistantTaskRunning()) return;
    hideOverlay();
    void browserContext.cleanup().catch(() => {});
  }, IDLE_DETACH_MS);
}

export interface ActionCatalogItem {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface RunActionOutcome {
  ok: boolean;
  isDone: boolean;
  extractedContent: string | null;
  error: string | null;
  /** The tab the action ended on. Absent when it acted on none, or closed it. */
  tab?: { id: number; title: string; url: string };
}

function bridgeContext(): AgentContext {
  // A fresh context per call: the browser context may have changed since the last call.
  return new AgentContext(
    'mcp-bridge',
    browserContext,
    new MessageManager(new MessageManagerSettings({})),
    new EventManager(),
    {},
  );
}

function bridgeActions(context: AgentContext): Action[] {
  return new ActionBuilder(context).buildDefaultActions().filter(action => !EXCLUDED_ACTIONS.has(action.name()));
}

/** The schema without what every tool repeats: the title is the tool name, and `intent` only feeds the overlay. */
function compactInputSchema(action: Action): Record<string, unknown> {
  const schema = convertZodToJsonSchema(action.schema.schema, action.name());
  delete schema.title;
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  return { ...schema, properties: 'intent' in properties ? { ...properties, intent: { type: 'string' } } : properties };
}

/** `acceptsCallIds` tells the bridge it may send `session` and `callId`; an older extension refuses unknown fields. */
export function listBridgeActions(): { actions: ActionCatalogItem[]; acceptsCallIds: true } {
  return {
    acceptsCallIds: true,
    actions: bridgeActions(bridgeContext()).map(action => ({
      name: action.name(),
      description:
        action.name() === 'execute_javascript'
          ? `${action.schema.description}. Recognized secrets come back as [REDACTED]; a bare value may not be recognized, so use secrets inside the script instead of returning them`
          : action.schema.description,
      inputSchema: compactInputSchema(action),
    })),
  };
}

type SelectorMap = Map<number, DOMElementNode>;
// The elements of the last snapshot each session received of a tab: what its @eN refs mean. Kept while the client
// thinks and across navigations (the element is then reported as changed), and dropped only with the tab.
const deliveredSnapshots = new Map<number, Map<string, SelectorMap>>();
const forgetSnapshot = (tabId: number) => void deliveredSnapshots.delete(tabId);
// Ended sessions are not announced, so only the most recent ones keep a snapshot of the tab.
const MAX_SESSIONS_PER_TAB = 8;

const snapshotOf = (tabId: number, session = ''): SelectorMap | undefined =>
  deliveredSnapshots.get(tabId)?.get(session);

function rememberSnapshot(tabId: number, session = '', selectorMap: SelectorMap): void {
  chrome.tabs.onRemoved?.addListener(forgetSnapshot); // the same function is registered once
  const sessions = deliveredSnapshots.get(tabId) ?? new Map<string, SelectorMap>();
  sessions.delete(session);
  sessions.set(session, selectorMap);
  if (sessions.size > MAX_SESSIONS_PER_TAB) sessions.delete([...sessions.keys()][0]);
  deliveredSnapshots.set(tabId, sessions);
}

/** What the refs mean after a snapshot that started at `startIndex`: below it the client still has the earlier list. */
function mergeSnapshot(earlier: SelectorMap | undefined, current: SelectorMap, startIndex: unknown): SelectorMap {
  if (typeof startIndex !== 'number' || !earlier) return current;
  return new Map([
    ...[...earlier].filter(([index]) => index < startIndex),
    ...[...current].filter(([index]) => index >= startIndex),
  ]);
}

// Actions that wait in the queue and can still be dropped.
const queuedCalls = new Set<string>();

/** True when the action had not started: it will not run. */
export function cancelQueuedAction(callId: string): boolean {
  return queuedCalls.delete(callId);
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs page actions one at a time: they share one browser context, whose current tab each of them moves. */
function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}

/** The overlay names what the client is doing: the action's own intent when it gives one, else the action. */
function overlayStatusFor(params: RunActionParams): string {
  const intent = params.input.intent;
  return typeof intent === 'string' && intent.trim() ? intent.trim() : params.action;
}

/** Everything a client reads passes here once: credentials masked, page text marked as such in a single block. */
function clientText(text: string | null): string | null {
  return text === null ? null : rewrapUntrustedContent(redactSecrets(text));
}

type ActionOutcome = Pick<ActionResult, 'error' | 'isDone' | 'extractedContent'>;

function outcomeOf(result: ActionOutcome): RunActionOutcome {
  return {
    ok: result.error === null,
    isDone: result.isDone,
    extractedContent: clientText(result.extractedContent),
    error: clientText(result.error),
  };
}

const failure = (error: unknown): ActionOutcome => ({
  // A page or browser failure is the action's result, so the client sees why instead of a generic error.
  error: error instanceof Error ? error.message : String(error),
  isDone: false,
  extractedContent: null,
});

function timeoutFor(params: RunActionParams): number {
  if (SLOW_ACTIONS.has(params.action)) return SLOW_ACTION_TIMEOUT_MS;
  // An action that takes its own limit (capture_download, wait_for_element) gets to end by itself first.
  const own = params.input.timeout_ms;
  return ACTION_TIMEOUT_MS + (typeof own === 'number' && own > 0 ? Math.min(own, MAX_OWN_TIMEOUT_MS) : 0);
}

/** The action's result; bad input is the only thing that throws. */
async function callAction(action: Action, params: RunActionParams): Promise<ActionOutcome> {
  try {
    return await action.call(params.input);
  } catch (error) {
    if (error instanceof InvalidInputError) throw new McpBridgeError('INVALID_PARAMS', error.message);
    return failure(error);
  }
}

const getTab = (tabId: number | null) =>
  tabId === null ? Promise.resolve(undefined) : chrome.tabs.get(tabId).catch(() => undefined);

/** The tab the action ended on. A click returns before the browser navigates, so its navigation is awaited here. */
async function tabAfter(action: string, before: chrome.tabs.Tab | undefined): Promise<chrome.tabs.Tab | undefined> {
  const tabId = browserContext.currentTabId ?? before?.id ?? null;
  if (INPUT_ACTIONS.has(action) && tabId !== null && tabId === before?.id && before.status !== 'loading') {
    await sleep(NAVIGATION_START_MS);
    const deadline = Date.now() + NAVIGATION_TIMEOUT_MS;
    let tab = await getTab(tabId);
    while (tab?.status === 'loading' && tab.url === before.url && Date.now() < deadline) {
      await sleep(NAVIGATION_POLL_MS);
      tab = await getTab(tabId);
    }
    if (tab?.status === 'loading') await waitForTabReady(tabId, NAVIGATION_TIMEOUT_MS).catch(() => {});
  }
  return getTab(tabId);
}

function describeTab(tab: chrome.tabs.Tab | undefined): RunActionOutcome['tab'] {
  if (tab?.id === undefined) return undefined;
  return {
    id: tab.id,
    title: untrustedInlineText(redactSecrets(tab.title ?? ''), TAB_TITLE_MAX_CHARS),
    url: untrustedInlineText(redactSecrets(tab.url ?? ''), TAB_URL_MAX_CHARS),
  };
}

/** A short snapshot of the page the action led to, so the client can act on it without asking. Null when it fails. */
async function snapshotAfterNavigation(
  context: AgentContext,
  tabId: number,
  session: string | undefined,
): Promise<string | null> {
  try {
    const state = await browserContext.getState();
    const snapshot = formatSnapshot(state, context.options.includeAttributes, { maxChars: ATTACHED_SNAPSHOT_CHARS });
    if (snapshot) rememberSnapshot(tabId, session, state.selectorMap);
    return snapshot || null;
  } catch (error) {
    logger.warning('Could not read the page after the action', error);
    return null;
  }
}

/**
 * The tab an action without a tabId acts on: the active tab when it is a web page, else the most recently used web
 * page of the focused window, else of any window. Undefined when no web page is open at all.
 */
export async function defaultTabId(): Promise<number | undefined> {
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active?.id !== undefined && isAutomatableWebUrl(active.url)) return active.id;
  return (
    mostRecentWebTab(await chrome.tabs.query({ lastFocusedWindow: true })) ??
    mostRecentWebTab(await chrome.tabs.query({}))
  );
}

function mostRecentWebTab(tabs: chrome.tabs.Tab[]): number | undefined {
  const webTabs = tabs.filter(tab => tab.id !== undefined && isAutomatableWebUrl(tab.url));
  webTabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return webTabs[0]?.id;
}

/** Runs one action on the page. Called from the queue, which owns the shared browser context meanwhile. */
async function runPageAction(
  params: RunActionParams,
  action: Action,
  context: AgentContext,
): Promise<RunActionOutcome> {
  // The caller's tab, or a web page when the active one is Chrome's own: outside a task the scoped context has no tab.
  const ownTabId = TAB_ACTIONS.has(params.action) ? params.input.tab_id : undefined;
  const tabId = typeof ownTabId === 'number' ? ownTabId : (params.tabId ?? (await defaultTabId()));
  if (browserContext instanceof ScopedBrowserContext) browserContext.setAllowedTabs(tabId === undefined ? [] : [tabId]);
  if (tabId === undefined) {
    // No web page is open yet: `open` has no tab to navigate, so it becomes `open_tab`, which needs none.
    const openTab = NEEDS_NO_TAB.has(params.action)
      ? bridgeActions(context).find(item => item.name() === 'open_tab')
      : undefined;
    if (!openTab) throw new McpBridgeError('TAB_UNAVAILABLE', t('bg_mcp_noActiveTab'));
    return reportAction(params, context, undefined, await callAction(openTab, params));
  }
  // Closing a tab does not bring it to the front first, and leaves no page to report on.
  if (params.action === 'close_tab') return outcomeOf(await callAction(action, params));

  try {
    await browserContext.switchTab(tabId);
  } catch (error) {
    return outcomeOf(failure(error));
  }
  const before = await getTab(tabId);
  // Shown before the action, so the pointer glides under the overlay; consecutive actions keep it up.
  if (!isAgentBrowserContext(browserContext)) {
    showOverlay(tabId, driverForMcpClient(params.client), overlayStatusFor(params));
  }
  // The client's refs mean the snapshot it received. `stale`: the page is read again before one is used, however
  // recent the last read. Without a snapshot there is nothing a ref could mean, so every index is refused.
  const seen = { ...build_initial_state(tabId), tabs: [], stale: true };
  context.actionState = { ...seen, selectorMap: snapshotOf(tabId, params.session) ?? seen.selectorMap };

  return reportAction(params, context, before, await callAction(action, params));
}

/** What the client gets for an action that ran: its outcome, the tab it ended on and, on a new page, a snapshot. */
async function reportAction(
  params: RunActionParams,
  context: AgentContext,
  before: chrome.tabs.Tab | undefined,
  result: ActionOutcome,
): Promise<RunActionOutcome> {
  // Given up on meanwhile: the browser context belongs to the next action in the queue now.
  if (context.controller.signal.aborted) return outcomeOf(result);
  if (params.action === 'snapshot' && result.error === null && before?.id !== undefined) {
    const state = (await browserContext.getCurrentPage()).getCachedState();
    const earlier = snapshotOf(before.id, params.session);
    if (state) {
      const seen = mergeSnapshot(earlier, state.selectorMap, params.input.start_index);
      rememberSnapshot(before.id, params.session, seen);
    }
  }
  const after = await tabAfter(params.action, before);
  const outcome = { ...outcomeOf(result), tab: describeTab(after) };
  const pageChanged = NAVIGATION_ACTIONS.has(params.action) || after?.id !== before?.id || after?.url !== before?.url;
  if (result.error !== null || after?.id === undefined || !pageChanged) return outcome;
  const snapshot = await snapshotAfterNavigation(context, after.id, params.session);
  if (!snapshot) return outcome;
  const content = [result.extractedContent, snapshot].filter(Boolean).join('\n\n');
  // The title may have arrived with the page.
  return { ...outcome, extractedContent: clientText(content), tab: describeTab(await getTab(after.id)) ?? outcome.tab };
}

/** The limit covers every step on the page, not only the action: a page that stopped answering blocks them all. */
async function runWithinLimit(
  params: RunActionParams,
  action: Action,
  context: AgentContext,
): Promise<RunActionOutcome> {
  const run = async () => {
    try {
      return await runPageAction(params, action, context);
    } finally {
      // Same as the agent after it reads the page: the numbered boxes are for the model, not left on the user's screen.
      if (!context.controller.signal.aborted) await browserContext.removeHighlight().catch(() => {});
    }
  };
  const timeoutMs = timeoutFor(params);
  try {
    return await withTimeout(run(), timeoutMs, () => context.controller.abort());
  } catch (error) {
    if (!context.controller.signal.aborted) throw error;
    return outcomeOf(failure(t('bg_mcp_actionTimeout', [String(timeoutMs / 1000)])));
  }
}

export async function runBridgeAction(params: RunActionParams): Promise<RunActionOutcome> {
  // The CLI agent of a running CLI task acts through these same calls; only the internal agent owns the page.
  if (isAssistantTaskRunning() && !isCliAgentTaskRunning()) {
    throw new McpBridgeError('TASK_BUSY', t('bg_mcp_taskBusy'));
  }
  const context = bridgeContext();
  const action = bridgeActions(context).find(item => item.name() === params.action);
  if (!action) throw new McpBridgeError('INVALID_PARAMS', `Unknown action: ${params.action}`);
  if (OFF_PAGE_ACTIONS.has(params.action)) {
    const outcome = outcomeOf(await callAction(action, params));
    // The tab the client works on stays the one its next call goes to.
    return { ...outcome, tab: describeTab(await getTab(params.tabId ?? null)) };
  }

  // Counted from the moment it is queued, so no task starts between two queued actions.
  beginMcpAction();
  cancelIdleDetach();
  const { callId } = params;
  if (callId !== undefined) queuedCalls.add(callId);
  try {
    return await enqueue(async () => {
      if (callId !== undefined && !queuedCalls.delete(callId)) return outcomeOf(failure(t('bg_mcp_actionCancelled')));
      return runWithinLimit(params, action, context);
    });
  } finally {
    if (endMcpAction() === 0) scheduleIdleDetach();
  }
}
