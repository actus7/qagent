import { randomUUID } from 'node:crypto';
import { BridgeError, type McpBridgeMethod } from './protocol';
import type { McpToolDefinition, McpToolHost, McpToolResult } from './jsonrpc';

export interface BridgeRequester {
  request(method: McpBridgeMethod, params: Record<string, unknown>): Promise<unknown>;
}

/** One browser action as the extension describes it (list_actions). */
export interface ActionCatalogEntry {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const MAX_TASK_CHARS = 8000;
const MODES = ['chat', 'plan', 'act'] as const;
const ACTION_TOOL_PREFIX = 'page_';
// After these the previous tab is no longer the one in use, so an answer that names no tab clears the memory.
const TAB_CHANGING_ACTIONS: ReadonlySet<string> = new Set(['open_tab', 'switch_tab', 'close_tab']);
// MCP clients commonly give up on a call after 60 s, so a longer wait would lose the answer.
const CALL_WAIT_MS = 50_000;
const STATUS_POLL_MS = 2_000;
const WAIT_NEXT_STEP = 'The browser is still working: call qagent_get_status with wait: true to wait for the end.';

export const QAGENT_TOOLS: McpToolDefinition[] = [
  {
    name: 'qagent_run_task',
    description:
      'Run a whole task in the browser with the agent of QAgent. Returns the final answer and a step summary. After ' +
      'about 50 seconds it answers {status: "running", taskId} and the task goes on: call qagent_get_status with ' +
      'wait: true for the result, and do not start the task again.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', minLength: 1, maxLength: MAX_TASK_CHARS, description: 'What the agent should do.' },
        mode: {
          type: 'string',
          enum: [...MODES],
          default: 'act',
          description: 'chat answers from the selected page; plan proposes steps; act performs them in the browser.',
        },
        url: {
          type: 'string',
          description: 'Optional http(s) URL to open in a new tab first. Otherwise the active tab is used.',
        },
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
  {
    name: 'qagent_list_tabs',
    description:
      'List the browser tabs (http and https) with their id, title and redacted URL. default: true marks the tab that ' +
      'a page_* call without tabId acts on.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'qagent_get_status',
    description:
      'Report whether QAgent is connected and busy, the running task (currentTask) and the last one with its answer ' +
      '(lastTask). When something is missing, "next" says what to do.',
    inputSchema: {
      type: 'object',
      properties: {
        wait: {
          type: 'boolean',
          default: false,
          description: 'Wait up to about 50 seconds for the running task to end. Call again while it is still busy.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'qagent_cancel_task',
    description: 'Cancel the task that is running in QAgent.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  return value;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T, field: string): T {
  if (value === undefined) return fallback;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${field} must be one of: ${allowed.join(', ')}`);
}

/** Early, human-readable checks for tool arguments. The extension validates again with zod. */
export function validateRunTaskArgs(args: Record<string, unknown>): Record<string, unknown> {
  const task = requireString(args.task, 'task').trim();
  if (task.length === 0 || task.length > MAX_TASK_CHARS) {
    throw new Error(`task must have 1 to ${MAX_TASK_CHARS} characters`);
  }
  const params: Record<string, unknown> = {
    task,
    mode: pickEnum(args.mode, MODES, 'act', 'mode'),
  };
  if (args.url !== undefined) {
    const url = requireString(args.url, 'url').trim();
    let protocol: string;
    try {
      protocol = new URL(url).protocol;
    } catch {
      throw new Error('url must be a valid URL');
    }
    if (protocol !== 'http:' && protocol !== 'https:') throw new Error('url must be http or https');
    params.url = url;
  }
  return params;
}

/** MCP tools for each browser action. The tool schema adds an optional tabId; the rest is the action input. */
export function actionTools(entries: ActionCatalogEntry[]): {
  tools: McpToolDefinition[];
  actionByTool: Map<string, string>;
} {
  const actionByTool = new Map<string, string>();
  const tools = entries.map(entry => {
    // page_info stays page_info; click becomes page_click. The action name itself is what run_action takes.
    const name = entry.name.startsWith(ACTION_TOOL_PREFIX) ? entry.name : `${ACTION_TOOL_PREFIX}${entry.name}`;
    actionByTool.set(name, entry.name);
    const properties = (entry.inputSchema.properties ?? {}) as Record<string, unknown>;
    return {
      name,
      description: entry.description,
      inputSchema: {
        ...entry.inputSchema,
        properties: {
          ...properties,
          tabId: {
            type: 'integer',
            minimum: 1,
            description: 'Default: the tab of your last call.',
          },
        },
      },
    };
  });
  return { tools, actionByTool };
}

export function isActionCatalogEntry(value: unknown): value is ActionCatalogEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<Record<keyof ActionCatalogEntry, unknown>>;
  return (
    typeof entry.name === 'string' &&
    typeof entry.description === 'string' &&
    typeof entry.inputSchema === 'object' &&
    entry.inputSchema !== null &&
    !Array.isArray(entry.inputSchema)
  );
}

function parseCatalog(value: unknown): ActionCatalogEntry[] {
  const actions = (value as { actions?: unknown } | null)?.actions;
  if (!Array.isArray(actions)) return [];
  return actions.filter(isActionCatalogEntry);
}

/** True when the page tool list would change: a first load, or any difference in the action list. */
export function catalogChanged(previous: ActionCatalogEntry[] | null, next: ActionCatalogEntry[]): boolean {
  return previous === null || JSON.stringify(previous) !== JSON.stringify(next);
}

export const EXTENSION_NOT_CONNECTED_MESSAGE =
  'The QAgent extension is not connected. Open the browser with the extension; in its options, turn on "Allow control ' +
  'by local MCP clients" with the token that "qagent pair" shows. Then call again.';

function isExtensionNotConnected(error: unknown): boolean {
  if (error instanceof BridgeError) return error.code === 'EXTENSION_NOT_CONNECTED';
  return error instanceof Error && error.message.startsWith('EXTENSION_NOT_CONNECTED');
}

interface BrowserTab {
  id: number;
  title?: string;
  url?: string;
}

/** What run_action answers. An older extension sends no `tab`. */
interface ActionOutcome {
  ok?: boolean;
  extractedContent?: string | null;
  error?: string | null;
  tab?: BrowserTab;
}

/** What get_status answers. An older extension sends neither task. */
interface ExtensionStatus {
  busy?: boolean;
  currentTask?: { taskId?: string; state?: string };
  lastTask?: unknown;
}

/** One line about the outcome and the tab, then the content as it is. The title is page text: it stays on its line. */
function actionText({ ok, tab, extractedContent, error }: ActionOutcome): string {
  const status = ok === false ? 'FAILED' : 'OK';
  const where = tab ? `, tab ${tab.id}: ${tab.title ?? ''} (${tab.url ?? ''})`.replace(/\s+/g, ' ') : '';
  return [`${status}${where}`, error, extractedContent].filter(Boolean).join('\n');
}

function isBusy(status: ExtensionStatus): boolean {
  return status.busy === true || status.currentTask?.state === 'running';
}

/** The promise's value, or undefined when it takes longer than `ms`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ActionToolsOptions {
  /** Last-known action list, read from disk, so page tools exist before the extension connects. */
  cachedCatalog?: ActionCatalogEntry[] | null;
  /** Persists each action list the extension returns. */
  saveCatalog?: (entries: ActionCatalogEntry[]) => void;
  /** The MCP client's name, sent with each action so the browser overlay shows who is driving it. */
  clientName?: () => string | undefined;
  /** How long run_task, and get_status with wait, hold a call. */
  waitMs?: number;
  pollMs?: number;
}

export interface QAgentToolHost extends McpToolHost {
  /** Asks the extension for its actions. Resolves true when the page tool list changed, null when nobody answered. */
  refreshActions(): Promise<boolean | null>;
}

function textResult(text: string, isError = false): McpToolResult {
  return isError ? { isError: true, content: [{ type: 'text', text }] } : { content: [{ type: 'text', text }] };
}

function jsonResult(value: unknown): McpToolResult {
  return textResult(JSON.stringify(value, null, 2));
}

function errorText(error: unknown): string {
  if (isExtensionNotConnected(error)) return EXTENSION_NOT_CONNECTED_MESSAGE;
  return error instanceof Error ? error.message : 'QAgent tool failed';
}

/**
 * Maps MCP tool calls onto bridge requests. The browser action tools are loaded from the extension on first use,
 * and retried until the extension answers. Bridge failures become tool errors, not protocol errors.
 */
export function createQaAgentToolHost(bridge: BridgeRequester, options: ActionToolsOptions = {}): QAgentToolHost {
  let catalog: ActionCatalogEntry[] | null = options.cachedCatalog ?? null;
  // The cached list is only a stand-in until the extension answers once in this process.
  let live = false;
  // An older extension refuses fields it does not know, so these are sent only to one that says it takes them.
  let acceptsCallIds = false;
  // This process is one MCP session: its @eN refs are kept apart from those of another session on the same tab.
  const session = randomUUID();
  const waitMs = options.waitMs ?? CALL_WAIT_MS;
  const pollMs = options.pollMs ?? STATUS_POLL_MS;
  // Kept here because each MCP session has its own process: another session, or the user, cannot move this one.
  let lastTabId: number | undefined;
  // Calls overlap, and a slow one that ends late must not bring its tab back: the last call made decides.
  let calls = 0;
  let lastTabCall = 0;
  // How a task ended after run_task had answered "running", for an extension that does not keep it.
  let lateOutcome: unknown;

  async function refreshActions(): Promise<boolean | null> {
    let entries: ActionCatalogEntry[];
    try {
      const answer = await bridge.request('list_actions', {});
      entries = parseCatalog(answer);
      acceptsCallIds = (answer as { acceptsCallIds?: unknown } | null)?.acceptsCallIds === true;
    } catch {
      // The extension is not connected yet; the last-known list stays and the next call retries.
      return null;
    }
    const changed = catalogChanged(catalog, entries);
    catalog = entries;
    live = true;
    if (changed) options.saveCatalog?.(entries);
    return changed;
  }

  async function runAction(
    action: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolResult> {
    // Cancelled while the tool list was loading: nothing has started yet.
    if (signal?.aborted) return textResult('Cancelled before it started.', true);
    const { tabId, ...input } = args;
    const call = ++calls;
    const client = options.clientName?.();
    // switch_tab and close_tab name their tab in tab_id; the remembered one would contradict it.
    const remembered = tabId === undefined && typeof input.tab_id !== 'number' ? lastTabId : undefined;
    const target = typeof tabId === 'number' ? tabId : remembered;
    const callId = acceptsCallIds ? randomUUID() : undefined;
    // An action that still waits behind another one is dropped, so the client can safely call it again.
    const cancel = () => void bridge.request('cancel_task', { callId }).catch(() => {});
    if (callId) signal?.addEventListener('abort', cancel, { once: true });
    let outcome: ActionOutcome;
    try {
      const params = {
        action,
        input,
        ...(target ? { tabId: target } : {}),
        ...(client ? { client } : {}),
        ...(callId ? { session, callId } : {}),
      };
      outcome = ((await bridge.request('run_action', params)) ?? {}) as ActionOutcome;
    } catch (error) {
      if (isExtensionNotConnected(error)) return textResult(EXTENSION_NOT_CONNECTED_MESSAGE, true);
      return textResult(errorText(error) + (await forgetClosedTab(remembered)), true);
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
    if (outcome.ok === false && !outcome.tab) {
      return textResult(actionText(outcome) + (await forgetClosedTab(remembered)), true);
    }
    // Closing some other tab does not move the caller.
    const closedOther = action === 'close_tab' && input.tab_id !== lastTabId;
    if (call > lastTabCall && !closedOther && (outcome.tab || TAB_CHANGING_ACTIONS.has(action))) {
      lastTabId = outcome.tab?.id;
      lastTabCall = call;
    }
    return textResult(actionText(outcome), outcome.ok === false);
  }

  async function listTabs(): Promise<{ tabs?: (BrowserTab & { default?: boolean })[] }> {
    return ((await bridge.request('list_tabs', {})) ?? {}) as { tabs?: BrowserTab[] };
  }

  /** After a failure on the remembered tab: when it is gone, forgets it and returns the sentence that says so. */
  async function forgetClosedTab(tabId: number | undefined): Promise<string> {
    if (tabId === undefined) return '';
    const { tabs } = await listTabs().catch(() => ({ tabs: undefined }));
    if (!tabs || tabs.some(tab => tab.id === tabId)) return '';
    if (lastTabId === tabId) lastTabId = undefined;
    return (
      `\nThe tab ${tabId} is closed or is not a web page anymore. The next call without tabId acts on the active tab; ` +
      'qagent_list_tabs shows the open ones.'
    );
  }

  async function listTabsWithDefault(): Promise<McpToolResult> {
    const result = await listTabs();
    if (!result.tabs?.some(tab => tab.id === lastTabId)) {
      if (result.tabs) lastTabId = undefined;
      return jsonResult(result);
    }
    const tabs = result.tabs.map(tab => ({ ...tab, default: tab.id === lastTabId ? true : undefined }));
    return jsonResult({ ...result, tabs });
  }

  async function runTask(args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolResult> {
    const params = validateRunTaskArgs(args);
    // Cancelled while the tool list was loading: nothing has started yet.
    signal?.throwIfAborted();
    lateOutcome = undefined;
    const run = bridge.request('run_task', params).then(result => {
      const { tabId } = (result ?? {}) as { tabId?: unknown };
      if (typeof tabId === 'number') lastTabId = tabId;
      return result;
    });
    // `origin` keeps this away from a task the user started in the side panel.
    const cancel = () => void bridge.request('cancel_task', { origin: 'mcp' }).catch(() => {});
    signal?.addEventListener('abort', cancel, { once: true });
    const ended = await within(run.then(jsonResult), waitMs).finally(() =>
      signal?.removeEventListener('abort', cancel),
    );
    if (ended) return ended;
    run.then(
      result => (lateOutcome = result),
      error => (lateOutcome = { state: 'failed', error: errorText(error) }),
    );
    const status = await within(
      bridge.request('get_status', {}).catch(() => undefined),
      pollMs,
    );
    const taskId = (status as ExtensionStatus | undefined)?.currentTask?.taskId;
    return jsonResult({ status: 'running', taskId, next: WAIT_NEXT_STEP });
  }

  async function getStatus(wait: boolean, signal?: AbortSignal): Promise<McpToolResult> {
    const deadline = Date.now() + (wait ? waitMs : 0);
    for (;;) {
      let status: ExtensionStatus;
      try {
        status = ((await bridge.request('get_status', {})) ?? {}) as ExtensionStatus;
      } catch (error) {
        if (!isExtensionNotConnected(error)) throw error;
        return jsonResult({ daemon: 'running', extensionConnected: false, next: EXTENSION_NOT_CONNECTED_MESSAGE });
      }
      if (!isBusy(status)) {
        return jsonResult({ extensionConnected: true, ...status, lastTask: status.lastTask ?? lateOutcome });
      }
      if (signal?.aborted || Date.now() + pollMs > deadline) {
        return jsonResult({ extensionConnected: true, ...status, next: WAIT_NEXT_STEP });
      }
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  }

  function callQAgentTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolResult> {
    switch (name) {
      case 'qagent_run_task':
        return runTask(args, signal);
      case 'qagent_get_status':
        return getStatus(args.wait === true, signal);
      case 'qagent_list_tabs':
        return listTabsWithDefault();
      case 'qagent_cancel_task':
        return bridge.request('cancel_task', {}).then(jsonResult);
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  return {
    refreshActions,
    async listTools() {
      if (!live) await refreshActions();
      return [...QAGENT_TOOLS, ...actionTools(catalog ?? []).tools];
    },
    async callTool(name, args, signal) {
      if (!live) await refreshActions();
      const action = actionTools(catalog ?? []).actionByTool.get(name);
      if (action) return runAction(action, args, signal);
      try {
        return await callQAgentTool(name, args, signal);
      } catch (error) {
        return textResult(errorText(error), true);
      }
    },
  };
}
