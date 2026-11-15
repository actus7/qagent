import { t } from '@extension/i18n';
import { hasManagedRestrictions, type McpBridgeResponseFrame } from '@extension/shared';
import { sleep } from '../../browser/util';
import { redactUrl } from '../../browser/page-telemetry';
import { addPanelMessageListener } from '../../port/panelPort';
import { routeSidePanelCommand } from '../../port/commandRouter';
import { runtimeStore } from '../../state/runtimeStore';
import { getManagedPolicy } from '../../state/managedPolicyState';
import { activeTaskOrigin, cancelActiveTask, isBrowserBusy, TaskBusyError } from '../../task/taskRunner';
import { createTaskCollector, type TaskRunOutcome } from './taskCollector';
import { listBridgeActions, runBridgeAction } from './actionRunner';
import { McpBridgeError, type ParsedBridgeRequest, type RunTaskParams } from './protocol';
import { createLogger } from '../../log';

const logger = createLogger('McpBridge');

const TAB_LOAD_TIMEOUT_MS = 15000;
const TAB_POLL_MS = 250;
// Set while an MCP-started task runs; the panel's own tasks are seen through runtimeStore.
let bridgeTaskId: string | null = null;

async function waitForTabComplete(tabId: number): Promise<void> {
  const deadline = Date.now() + TAB_LOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') return;
    await sleep(TAB_POLL_MS);
  }
}

/** Opens the requested URL (or uses the active tab) and returns the tab the task will run on. */
async function resolveTaskTab(url: string | undefined): Promise<number> {
  if (url) {
    const created = await chrome.tabs.create({ url, active: true });
    if (created.id === undefined) throw new McpBridgeError('TAB_UNAVAILABLE', t('bg_mcp_noActiveTab'));
    await waitForTabComplete(created.id);
    return created.id;
  }

  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active?.id === undefined) throw new McpBridgeError('TAB_UNAVAILABLE', t('bg_mcp_noActiveTab'));
  return active.id;
}

async function runTask(params: RunTaskParams): Promise<TaskRunOutcome & { taskId: string; tabId: number }> {
  if (bridgeTaskId || isBrowserBusy()) throw new McpBridgeError('TASK_BUSY', t('bg_task_busy'));
  const taskId = crypto.randomUUID();
  // Claimed before the tab is opened, so a concurrent run_task is refused instead of opening a tab it then abandons.
  bridgeTaskId = taskId;
  let tabId: number;
  try {
    tabId = await resolveTaskTab(params.url);
  } catch (error) {
    bridgeTaskId = null;
    throw error;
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
    if (error instanceof TaskBusyError) throw new McpBridgeError('TASK_BUSY', error.message);
    throw new McpBridgeError('TASK_START_FAILED', error instanceof Error ? error.message : String(error));
  } finally {
    unobserve();
    bridgeTaskId = null;
  }
  return { taskId, tabId, ...collector.result() };
}

async function listTabs() {
  const tabs = await chrome.tabs.query({});
  const items = [];
  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url || !/^https?:\/\//i.test(tab.url)) continue;
    items.push({
      id: tab.id,
      windowId: tab.windowId,
      active: tab.active,
      title: tab.title ?? '',
      url: redactUrl(tab.url),
    });
  }
  return { tabs: items };
}

function getStatus() {
  const policy = getManagedPolicy();
  return {
    extensionVersion: chrome.runtime.getManifest().version,
    busy: bridgeTaskId !== null || isBrowserBusy(),
    sidePanelConnected: runtimeStore.getState().currentPort !== null,
    managedRestrictions: hasManagedRestrictions(policy),
  };
}

/** Executes one validated bridge request. Only the normal task pipeline can start work. */
export async function handleBridgeRequest(request: ParsedBridgeRequest): Promise<unknown> {
  switch (request.method) {
    case 'run_task':
      return runTask(request.params);
    case 'list_tabs':
      return listTabs();
    case 'get_status':
      return getStatus();
    case 'cancel_task': {
      // `origin` narrows the cancel to a task started that way (the bridge's own timeout cancel uses 'mcp').
      const { origin } = request.params;
      if (origin !== undefined && origin !== activeTaskOrigin()) return { cancelled: false };
      await cancelActiveTask();
      return { cancelled: true };
    }
    case 'list_actions':
      return listBridgeActions();
    case 'run_action':
      return runBridgeAction(request.params);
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
