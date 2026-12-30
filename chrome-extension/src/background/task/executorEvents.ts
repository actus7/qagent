import { Actors as ChatActors, chatHistoryStore } from '@extension/storage';
import { t } from '@extension/i18n';
import type { ExecutionPortEventMessage, SidePanelResponseMessage } from '@extension/shared';
import type { Executor } from '../agent/executor';
import { ExecutionState } from '../agent/event/types';
import { createLogger } from '../log';
import { applyOverlayMode, hideOverlay, showOverlay } from '../overlay/overlayMessaging';
import { postToPanel, sendToPanelPorts } from '../port/panelPort';
import { taskTabGroups } from '../services/tab-groups';
import { browserContext, isAgentBrowserContext } from '../state/browserSession';
import { runtimeStore } from '../state/runtimeStore';

const logger = createLogger('background');

/** Saves the final answer of a task to its chat and shows it in the panel. */
export async function deliverFinalAnswer(taskId: string, content: string, timestamp = Date.now()): Promise<void> {
  const streamId = crypto.randomUUID();
  // A failed history write must not swallow the completion: the caller's terminal event still has to reach the panel.
  await chatHistoryStore
    .addMessage(taskId, { actor: ChatActors.ASSISTANT, content, timestamp, streamId, kind: 'answer' })
    .catch(error => logger.error('Failed to save the final answer to chat history:', error));
  postToPanel({ type: 'assistant_delta', taskId, streamId, content, finished: true });
}

export function subscribeToExecutorEvents(
  executor: Executor,
  onTerminal: (event: ExecutionPortEventMessage) => void,
  onStep?: (step: number) => void,
) {
  // Clear previous event listeners to prevent multiple subscriptions
  executor.clearExecutionEvents();

  // Reset overlay status for new task
  runtimeStore.getState().setOverlayStatusText(null);

  // Subscribe to new events
  executor.subscribeExecutionEvents(async event => {
    if (onStep && event.data.step > 0) onStep(event.data.step);
    if (event.state === ExecutionState.TASK_OK && event.data.details && event.data.details !== event.data.taskId) {
      await deliverFinalAnswer(event.data.taskId, event.data.details, event.timestamp);
    }
    try {
      const executionMessage: SidePanelResponseMessage = {
        type: 'execution',
        actor: event.actor,
        state: event.state,
        data: event.data,
        timestamp: event.timestamp,
      };
      // The terminal state is reported even without a panel, so unattended (scheduled) runs get their outcome.
      if ([ExecutionState.TASK_OK, ExecutionState.TASK_FAIL, ExecutionState.TASK_CANCEL].includes(event.state)) {
        onTerminal(executionMessage);
      } else sendToPanelPorts(executionMessage);
    } catch (error) {
      logger.error('Failed to send message to side panel:', error);
    }

    // Forward relevant events to the content script overlay only for chrome debugger mode.
    if (!isAgentBrowserContext(browserContext)) {
      const tabId = browserContext.currentTabId;

      switch (event.state) {
        case ExecutionState.TASK_START:
          showOverlay(tabId, 'qagent', t('exec_task_start'));
          break;
        case ExecutionState.TASK_OK:
        case ExecutionState.TASK_FAIL:
        case ExecutionState.TASK_CANCEL:
          hideOverlay();
          break;
        case ExecutionState.ACT_START: {
          // Also moves the overlay to the tab the agent is on now, as the MCP path does.
          showOverlay(tabId, 'qagent', event.data?.details || t('exec_step_start'));
          // Tabs the task opened since the last step join the task's tab group.
          void browserContext
            .getAllTabIds()
            .then(tabIds => taskTabGroups.sync(event.data.taskId, [...tabIds]))
            .catch(error => logger.warning('Tab group sync skipped', error));
          break;
        }
        case ExecutionState.TASK_PAUSE:
          applyOverlayMode(tabId, 'paused');
          break;
        case ExecutionState.TASK_RESUME:
          applyOverlayMode(tabId, 'running');
          break;
      }
    }
  });
}
