import { t } from '@extension/i18n';
import {
  isSidePanelCommandMessage,
  SIDE_PANEL_CONNECTION_PORT_NAME,
  type SidePanelResponseMessage,
} from '@extension/shared';
import { ExecutionState } from '../agent/event/types';
import { hideOverlay } from '../overlay/overlayMessaging';
import { createLogger } from '../log';
import { openAgentPanel } from '../services/agent-panel';
import { runtimeStore } from '../state/runtimeStore';
import { cancelActiveTask, isBrowserBusy } from '../task/taskRunner';
import { routeSidePanelCommand } from './commandRouter';
import { systemTaskEvent } from './panelPort';

const logger = createLogger('background');
const SIDE_PANEL_URL = chrome.runtime.getURL('side-panel/index.html');
const TASK_CONTROL_TYPES: ReadonlySet<string> = new Set([
  'cancel_task',
  'pause_task',
  'resume_task',
  'answer_question',
]);

export function setupSidePanelBehavior(): void {
  if (!chrome.sidePanel) {
    // Firefox has no side panel: the toolbar button opens the sidebar_action instead.
    chrome.action.onClicked.addListener(tab => {
      openAgentPanel(tab.windowId).catch(error => logger.warning('Could not open the sidebar', error));
    });
    return;
  }
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(error => logger.error(error));
}

function getMessageType(message: unknown): string {
  if (typeof message === 'object' && message !== null && 'type' in message) {
    const { type } = message as { type?: unknown };
    if (typeof type === 'string') return type;
  }
  return 'unknown';
}

// Setup connection listener for long-lived connections (e.g., side panel)
export function registerSidePanelPortListener(): void {
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== SIDE_PANEL_CONNECTION_PORT_NAME) return;

    const senderUrl = port.sender?.url;
    const senderId = port.sender?.id;

    if (!senderUrl || senderId !== chrome.runtime.id || senderUrl !== SIDE_PANEL_URL) {
      logger.warning('Blocked unauthorized side-panel-connection', senderId, senderUrl);
      port.disconnect();
      return;
    }

    runtimeStore.getState().addPanelPort(port);
    // A panel that closed mid-request makes postMessage throw; the reply has nowhere to go, so it is dropped.
    const postPortMessage = (payload: SidePanelResponseMessage) => {
      try {
        port.postMessage(payload);
      } catch {
        /* The panel disconnected while the request was running. */
      }
    };

    port.onMessage.addListener(async incomingMessage => {
      if (!isSidePanelCommandMessage(incomingMessage)) {
        return postPortMessage({ type: 'error', error: t('errors_cmd_unknown', [getMessageType(incomingMessage)]) });
      }

      const { panelTask, setPanelTask } = runtimeStore.getState();
      // A panel controls only the task it started, never one of another panel, an MCP client or a schedule.
      if (TASK_CONTROL_TYPES.has(incomingMessage.type) && panelTask?.port !== port) return;

      // Only the commands that start a task carry `task`. A busy browser refuses them, so nothing changes owner then.
      const startedTaskId = 'task' in incomingMessage ? incomingMessage.taskId : null;
      const ownsTask = startedTaskId !== null && !isBrowserBusy();
      if (ownsTask) setPanelTask({ taskId: startedTaskId, port });

      try {
        await routeSidePanelCommand(incomingMessage, postPortMessage);
      } catch (error) {
        logger.error('Error handling port message:', error);
        const details = error instanceof Error ? error.message : t('errors_unknown');
        // The panel locks when it sends a task and only a terminal event unlocks it, so a refused task ends as failed.
        postPortMessage(
          startedTaskId !== null
            ? systemTaskEvent(startedTaskId, ExecutionState.TASK_FAIL, details)
            : { type: 'error', error: details },
        );
      } finally {
        if (ownsTask) setPanelTask(null);
      }
    });

    port.onDisconnect.addListener(() => {
      // Also fired when the panel is closed: only a task this panel started is cancelled, never one of another panel,
      // an MCP client or a schedule.
      logger.info('Side panel disconnected');
      const { panelTask, removePanelPort, setPanelTask } = runtimeStore.getState();
      removePanelPort(port);
      if (panelTask?.port !== port) return;
      setPanelTask({ ...panelTask, port: null });
      void cancelActiveTask();
      // The panel task's overlay goes with it; one an MCP client shows stays up while it keeps driving the page.
      hideOverlay();
    });
  });
}
