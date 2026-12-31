import { t } from '@extension/i18n';
import { hasManagedRestrictions, type McpBridgeResponseFrame } from '@extension/shared';
import { waitForTabReady } from '../../browser/tab-ready';
import { sleep } from '../../browser/util';
import { redactUrl } from '../../browser/page-telemetry';
import { addPanelMessageListener } from '../../port/panelPort';
import { routeSidePanelCommand } from '../../port/commandRouter';
import { isPanelConnected } from '../../state/runtimeStore';
import { getManagedPolicy } from '../../state/managedPolicyState';
import { activeTaskOrigin, cancelActiveTask, isBrowserBusy, TaskBusyError } from '../../task/taskRunner';
import { createTaskCollector, type TaskRunOutcome } from './taskCollector';
import { cancelQueuedAction, defaultTabId, listBridgeActions, runBridgeAction } from './actionRunner';
import { canReload, noteClientCall, reloadWhenIdle } from './selfUpdate';
import { McpBridgeError, type ParsedBridgeRequest, type RunTaskParams } from './protocol';
import { createLogger, redactSecrets } from '../../log';

const logger = createLogger('McpBridge');

const TAB_LOAD_TIMEOUT_MS = 15000;
// A cancelled task still closes its browser session; longer than the task runner's own cleanup limit (5 s).
const CANCEL_WAIT_MS = 7000;
const CANCEL_POLL_MS = 100;
// Set while an MCP-started task runs; the panel's own tasks are seen through the task runner.
let bridgeTaskId: string | null = null;
// A cancel that arrives while the task still opens its tab: the task runner has nothing to stop yet.
let cancelledBeforeStart = false;

interface BridgeTaskReport {
  taskId: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  answer?: string;
  error?: string;
}
// How the last MCP task ended, for a client whose run_task call ended before the task did. In memory only.
let lastTask: BridgeTaskReport | null = null;

function taskReport(taskId: string, { status, answer, error }: Omit<TaskRunOutcome, 'steps'>): BridgeTaskReport {
  // 'unknown': the task ended without saying how. An answer means the work was done.
  const state = status === 'unknown' ? (answer === null ? 'failed' : 'completed') : status;
  return { taskId, state, ...(answer !== null && { answer }), ...(error !== null && { error }) };
}

/** Opens the requested URL (or uses the active tab) and returns the tab the task will run on. */
async function resolveTaskTab(url: string | undefined): Promise<number> {
  if (url) {
    const created = await chrome.tabs.create({ url, active: true });
    if (created.id === undefined) throw new McpBridgeError('TAB_UNAVAILABLE', t('bg_mcp_noActiveTab'));
    await waitForTabReady(created.id, TAB_LOAD_TIMEOUT_MS);
    return created.id;
  }

  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active?.id === undefined) throw new McpBridgeError('TAB_UNAVAILABLE', t('bg_mcp_noActiveTab'));
  return active.id;
}

async function runTask(params: RunTaskParams): Promise<TaskRunOutcome & { taskId: string; tabId: number }> {
  if (bridgeTaskId || isBrowserBusy()) throw new McpBridgeError('TASK_BUSY', t('bg_mcp_taskBusy'));
  const taskId = crypto.randomUUID();
  // Claimed before the tab is opened, so a concurrent run_task is refused instead of opening a tab it then abandons.
  bridgeTaskId = taskId;
  cancelledBeforeStart = false;
  let tabId: number;
  try {
    tabId = await resolveTaskTab(params.url);
  } catch (error) {
    bridgeTaskId = null;
    throw error;
  }
  if (cancelledBeforeStart) {
    bridgeTaskId = null;
    lastTask = { taskId, state: 'cancelled' };
    return { taskId, tabId, status: 'cancelled', answer: null, error: null, steps: [] };
  }
  const collector = createTaskCollector(taskId);
  const unobserve = addPanelMessageListener(collector.observe);
  try {
    // Same pipeline as the side panel; runAssistantTask applies the managed policy.
    await routeSidePanelCommand(
      {
        type: 'new_task',
        task: params.task,
        taskId,
        tabId,
        options: {
          mode: params.mode,
          tabIds: [tabId],
          modelAgent: 'navigator',
        },
      },
      () => {},
      'mcp',
    );
  } catch (error) {
    // Refused, so it never was a task: the report of the last one stays.
    if (error instanceof TaskBusyError) throw new McpBridgeError('TASK_BUSY', t('bg_mcp_taskBusy'));
    const message = error instanceof Error ? error.message : String(error);
    lastTask = { taskId, state: 'failed', error: message };
    throw new McpBridgeError('TASK_START_FAILED', message);
  } finally {
    unobserve();
    bridgeTaskId = null;
  }
  const outcome = collector.result();
  lastTask = taskReport(taskId, outcome);
  return { taskId, tabId, ...outcome };
}

async function listTabs() {
  const [tabs, defaultId] = await Promise.all([chrome.tabs.query({}), defaultTabId()]);
  const items = [];
  for (const tab of tabs) {
    // A tab that was just opened only has the address it is going to
    const url = tab.url || tab.pendingUrl;
    if (tab.id === undefined || !url || !/^https?:\/\//i.test(url)) continue;
    items.push({
      id: tab.id,
      windowId: tab.windowId,
      active: tab.active,
      // The tab a call without tabId acts on
      ...(tab.id === defaultId && { default: true }),
      title: redactSecrets(tab.title ?? ''),
      url: redactUrl(url),
    });
  }
  return { tabs: items };
}

const isBusy = () => bridgeTaskId !== null || isBrowserBusy();

async function getStatus() {
  const policy = getManagedPolicy();
  const currentTask: BridgeTaskReport | null = bridgeTaskId ? { taskId: bridgeTaskId, state: 'running' } : null;
  return {
    extensionVersion: chrome.runtime.getManifest().version,
    busy: isBusy(),
    sidePanelConnected: isPanelConnected(),
    managedRestrictions: hasManagedRestrictions(policy),
    // Undefined, so left out, except in the copy that the daemon updates
    canReload: await canReload(isBusy()),
    ...(currentTask && { currentTask }),
    ...(lastTask && { lastTask }),
  };
}

/** Stops the running task and waits for the browser to be free, so the client's next call is not refused. */
async function cancelTask(): Promise<{ cancelled: true; busy: boolean }> {
  await cancelActiveTask();
  const deadline = Date.now() + CANCEL_WAIT_MS;
  while (isBusy() && Date.now() < deadline) await sleep(CANCEL_POLL_MS);
  return { cancelled: true, busy: isBusy() };
}

/** Executes one validated bridge request. Only the normal task pipeline can start work. */
export async function handleBridgeRequest(request: ParsedBridgeRequest): Promise<unknown> {
  switch (request.method) {
    case 'run_task':
      noteClientCall();
      return runTask(request.params);
    case 'list_tabs':
      return listTabs();
    case 'get_status':
      return getStatus();
    case 'cancel_task': {
      // `origin` narrows the cancel to a task started that way (the bridge's own timeout cancel uses 'mcp').
      const { origin, callId } = request.params;
      if (callId !== undefined) return { cancelled: cancelQueuedAction(callId) };
      const running = activeTaskOrigin();
      if (bridgeTaskId && !running) cancelledBeforeStart = true;
      else if (origin !== undefined && origin !== running) return { cancelled: false };
      return cancelTask();
    }
    case 'list_actions':
      return listBridgeActions();
    case 'run_action':
      noteClientCall();
      return runBridgeAction(request.params);
    case 'reload_extension':
      return reloadWhenIdle(isBusy());
  }
}

/** Builds the response frame for a handler outcome. Internal error details are not exposed to the bridge. */
export function toBridgeResponse(
  id: string,
  outcome: { ok: true; result: unknown } | { ok: false; error: unknown },
): McpBridgeResponseFrame {
  if (outcome.ok) return { type: 'response', id, ok: true, result: outcome.result };
  if (outcome.error instanceof McpBridgeError) {
    return { type: 'response', id, ok: false, error: { code: outcome.error.code, message: outcome.error.message } };
  }
  // The client gets a generic message; the cause stays in the extension's own log for diagnosis.
  logger.error('MCP bridge request failed', outcome.error);
  return { type: 'response', id, ok: false, error: { code: 'INTERNAL', message: t('bg_mcp_internalError') } };
}
