import { t } from '@extension/i18n';
import { describeModelError } from '../agent/agents/errors';
import { Actors, chatHistoryStore } from '@extension/storage';
import type { ExecutionPortEventMessage, SidePanelTaskCommand } from '@extension/shared';
import type { Executor } from '../agent/executor';
import { ExecutionState } from '../agent/event/types';
import { buildTaskMemory, composeFollowUpTask, type TaskMemoryOutcome } from '../agent/task-memory';
import { createLogger } from '../log';
import { withTimeout } from '../browser/page-script';
import ScopedBrowserContext from '../browser/scoped-context';
import { postToPanel, systemTaskEvent } from '../port/panelPort';
import { loadConversationContext, streamBrowserAnswer } from '../services/browser-assistant';
import { compactIfNeeded } from '../services/conversation-compaction';
import { attentionEventForState, notifyTaskAttention } from '../services/task-notifications';
import { loadAssistantModel } from '../services/assistant-model';
import { assertManagedProvidersAllowed, loadManagedPolicy } from '../services/managedPolicy';
import { buildFileAttachmentNote } from '../services/assistant-attachments';
import { browserContext, isAgentBrowserContext } from '../state/browserSession';
import { runtimeStore } from '../state/runtimeStore';
import { mcpActionsInFlight } from '../state/mcpActivity';
import { startAgentBrowserStream, stopAgentBrowserStream, syncAgentBrowserToTabUrl } from './agentBrowserControl';
import { deliverFinalAnswer, subscribeToExecutorEvents } from './executorEvents';
import { clearRunningTask, saveRunningTask, startServiceWorkerKeepAlive, updateRunningTaskSteps } from './runState';
import { setupExecutor } from './setupExecutor';
import { taskTabGroups } from '../services/tab-groups';
import { runCliAgentTask, selectedCliRunner } from '../services/mcpBridge/cliTask';
import { driverForCliRunner } from '../overlay/overlayDriver';
import { hideOverlay, showOverlay } from '../overlay/overlayMessaging';

/** Who started a task: only a task the side panel started is cancelled when the panel closes. */
export type TaskOrigin = 'panel' | 'mcp' | 'schedule';

/** Thrown when a task is requested while another task or an MCP page action owns the browser. */
export class TaskBusyError extends Error {
  constructor() {
    super(t('bg_task_busy'));
    this.name = 'TaskBusyError';
  }
}

// The single in-flight assistant task. Only this module reads or writes it.
let activeTask: AbortController | null = null;
let activeOrigin: TaskOrigin | null = null;
const logger = createLogger('background');

// Cleanup (debugger detach, tab group, memory write) is bounded: a hang there must not hide the outcome from the user
// or keep every later task refused as busy.
const CLEANUP_TIMEOUT_MS = 5_000;

const TASK_OUTCOMES: Record<string, TaskMemoryOutcome | undefined> = {
  [ExecutionState.TASK_OK]: 'completed',
  [ExecutionState.TASK_FAIL]: 'failed',
  [ExecutionState.TASK_CANCEL]: 'cancelled',
  [ExecutionState.TASK_PAUSE]: 'paused',
};

// Each act task runs in a fresh executor, so the next follow-up gets what this run did from the stored memory.
async function rememberTask(
  sessionId: string,
  task: string,
  executor: Executor,
  terminalEvent: ExecutionPortEventMessage | null,
  tabId: number,
): Promise<void> {
  const outcome = terminalEvent ? TASK_OUTCOMES[terminalEvent.state] : undefined;
  if (!outcome) return;
  try {
    const url = await chrome.tabs.get(tabId).then(
      tab => tab.url ?? null,
      () => null,
    );
    const run = executor.getRunMemory();
    await chatHistoryStore.setTaskMemory(
      sessionId,
      buildTaskMemory({ task, outcome, finalAnswer: run.finalAnswer, url, actions: run.actions }),
    );
  } catch (error) {
    // A failed memory write must not change the outcome the user already sees
    logger.error('Failed to save the task memory for follow-ups:', error);
  }
}

// A pause asked for while the task is still being set up (no executor yet) is applied as soon as the executor exists,
// instead of being dropped.
let pauseRequested = false;

/** False when the running task cannot be paused: the daemon has no pause, so a CLI agent keeps driving the page. */
export async function pauseActiveTask(): Promise<boolean> {
  if (cliTaskRunning) return false;
  const { currentExecutor } = runtimeStore.getState();
  if (currentExecutor) await currentExecutor.pause();
  else if (activeTask) pauseRequested = true;
  return true;
}

export async function resumeActiveTask(): Promise<void> {
  pauseRequested = false;
  await runtimeStore.getState().currentExecutor?.resume();
}

export async function cancelActiveTask(): Promise<void> {
  activeTask?.abort();
  await runtimeStore.getState().currentExecutor?.cancel();
}

export function isAssistantTaskRunning(): boolean {
  return activeTask !== null;
}

/** The origin of the running task, or null when none runs. */
export function activeTaskOrigin(): TaskOrigin | null {
  return activeOrigin;
}

/** True while a task runs or an MCP client is mid-action: the single busy check for every entry point. */
export function isBrowserBusy(): boolean {
  return activeTask !== null || mcpActionsInFlight() > 0;
}

// A CLI agent task drives the page through the MCP tools itself, so those calls must not be refused as busy.
let cliTaskRunning = false;

export function isCliAgentTaskRunning(): boolean {
  return cliTaskRunning;
}

export interface AssistantTaskHooks {
  /** Who started the task (default: the side panel). */
  origin?: TaskOrigin;
  /** Called once the task has ended, with its terminal state (null when none was emitted) and its details. */
  onFinished?: (state: string | null, details: string) => void;
}

/** True when no panel shows (and saves) how the task ended. An MCP task has no chat to save to, so it never counts. */
function endsUnseen(origin: TaskOrigin): boolean {
  return origin === 'schedule' || (origin === 'panel' && !runtimeStore.getState().panelTask?.port);
}

export async function runAssistantTask(
  message: SidePanelTaskCommand,
  replaySessionId?: string,
  hooks: AssistantTaskHooks = {},
): Promise<void> {
  if (isBrowserBusy()) throw new TaskBusyError();
  const controller = new AbortController();
  activeTask = controller;
  const origin = hooks.origin ?? 'panel';
  activeOrigin = origin;
  pauseRequested = false;
  const stopKeepAlive = startServiceWorkerKeepAlive();
  const options = message.options ?? {};
  const mode = options.mode ?? 'act';
  const tabIds = [...new Set(options.tabIds ?? [message.tabId])];
  const primaryTabId = tabIds.includes(message.tabId) ? message.tabId : tabIds[0];
  let executor: Executor | null = null;
  let terminalEvent: ExecutionPortEventMessage | null = null;
  const emit = (state: ExecutionState, details = '') => {
    const event = systemTaskEvent(message.taskId, state, details);
    if (state === ExecutionState.TASK_START) postToPanel(event);
    else terminalEvent = event;
  };
  try {
    // The slot is claimed before this check (it may wait on chrome.storage.managed), so a pause or stop sent meanwhile
    // finds the task. Every entry point (panel, MCP, schedule, replay) goes through here, so all follow the same policy.
    await assertManagedProvidersAllowed(await loadManagedPolicy());
    // For every mode: when the worker dies, the next one tells the chat why its last message has no answer.
    await saveRunningTask({
      taskId: message.taskId,
      task: message.task,
      mode,
      tabIds,
      stepCount: 0,
      status: 'running',
      startedAt: Date.now(),
    });
    if (mode !== 'act') {
      emit(ExecutionState.TASK_START);
      const model = await loadAssistantModel(options.modelAgent);
      // Compaction is best effort: when it fails the budgeted history is still sent.
      await compactIfNeeded(message.taskId, model)
        .then(compacted => {
          if (compacted) postToPanel({ type: 'conversation_compacted', taskId: message.taskId, compacted });
        })
        .catch(error => logger.error('Automatic compaction failed; sending the trimmed history instead:', error));
      await streamBrowserAnswer({
        taskId: message.taskId,
        task: message.task,
        tabIds,
        mode,
        attachments: message.attachments,
        model,
        signal: controller.signal,
        post: postToPanel,
      });
      if (controller.signal.aborted) emit(ExecutionState.TASK_CANCEL, t('bg_task_interrupted'));
      else emit(ExecutionState.TASK_OK);
      return;
    }
    if (tabIds.length === 0) throw new Error(t('bg_task_selectTab'));
    const cliRunner = await selectedCliRunner();
    if (cliRunner) {
      // The CLI agent is chosen in options: the daemon runs it and its steps reach the panel as they happen.
      emit(ExecutionState.TASK_START);
      // The overlay takes the CLI's colour; the CLI's own steps drive the status text.
      const overlayOn = !isAgentBrowserContext(browserContext);
      const driver = driverForCliRunner(cliRunner);
      if (overlayOn) showOverlay(primaryTabId, driver, t('exec_task_start'));
      cliTaskRunning = true;
      const outcome = await runCliAgentTask({
        taskId: message.taskId,
        task: message.task,
        tabId: primaryTabId,
        runner: cliRunner,
        signal: controller.signal,
        post: event => {
          if (overlayOn && event.state === ExecutionState.ACT_START && event.data.details) {
            showOverlay(primaryTabId, driver, event.data.details);
          }
          postToPanel(event);
        },
      }).finally(() => {
        cliTaskRunning = false;
      });
      if (overlayOn) hideOverlay();
      if (controller.signal.aborted) emit(ExecutionState.TASK_CANCEL, t('bg_task_interrupted'));
      else if (outcome.ok) {
        if (outcome.text) await deliverFinalAnswer(message.taskId, outcome.text);
        emit(ExecutionState.TASK_OK, outcome.text);
      } else emit(ExecutionState.TASK_FAIL, outcome.error ?? '');
      return;
    }
    if (browserContext instanceof ScopedBrowserContext) browserContext.setAllowedTabs(tabIds);
    await taskTabGroups.start(message.taskId, tabIds);
    // Independent reads: started together so the task memory does not wait for the conversation load
    const memoryRequest = chatHistoryStore.getTaskMemory(message.taskId).catch(error => {
      logger.error('Failed to read the task memory for follow-ups:', error);
      return null;
    });
    const [{ summary, messages: history }, memory] = await Promise.all([
      loadConversationContext(message.taskId),
      memoryRequest,
    ]);
    // The request being sent is already the last chat message; it is passed as the current task below.
    const previous = history
      .slice(0, -1)
      .slice(-10)
      .map(item => `${item.role === 'user' ? 'human' : 'ai'}: ${item.content}`);
    const conversation = [summary ? `summary of earlier messages: ${summary}` : '', ...previous]
      .filter(Boolean)
      .join('\n');
    const currentTask = [message.task, buildFileAttachmentNote(message.attachments)].filter(Boolean).join('\n\n');
    const task = composeFollowUpTask({ memory, history: conversation, currentTask });
    // Only the panel can answer ask_user or hand control back, so other runs never wait for a person.
    const interactive = origin === 'panel';
    executor = await setupExecutor(message.taskId, task, browserContext, options, message.attachments, interactive);
    if (controller.signal.aborted) {
      emit(ExecutionState.TASK_CANCEL, t('bg_task_interrupted'));
      return;
    }
    await browserContext.switchTab(primaryTabId);
    if (controller.signal.aborted) {
      emit(ExecutionState.TASK_CANCEL, t('bg_task_interrupted'));
      return;
    }
    if (isAgentBrowserContext(browserContext)) {
      await syncAgentBrowserToTabUrl(browserContext, message.tabId);
      await startAgentBrowserStream(message.taskId);
    }
    subscribeToExecutorEvents(
      executor,
      event => {
        terminalEvent = event;
      },
      step => {
        updateRunningTaskSteps(step).catch(error => logger.error('Failed to save the running task step:', error));
      },
    );
    if (controller.signal.aborted) {
      emit(ExecutionState.TASK_CANCEL, t('bg_task_interrupted'));
      return;
    }
    // Registered once its events reach the panel, so a pause or resume sent from now on is reported.
    runtimeStore.getState().setExecutor(executor);
    if (pauseRequested) {
      pauseRequested = false;
      await executor.pause();
    }
    if (replaySessionId) await executor.replayHistory(replaySessionId);
    else await executor.execute();
  } catch (error) {
    if (controller.signal.aborted) emit(ExecutionState.TASK_CANCEL, t('bg_task_interrupted'));
    else emit(ExecutionState.TASK_FAIL, describeModelError(error, t));
  } finally {
    stopKeepAlive();
    // Assigned from the event callback, which TypeScript cannot see here; the cast restores the declared type.
    const finalEvent = terminalEvent as ExecutionPortEventMessage | null;
    const cleanup = async () => {
      await clearRunningTask();
      await taskTabGroups.finish(message.taskId);
      if (executor) {
        await rememberTask(message.taskId, message.task, executor, finalEvent, primaryTabId);
        await executor.cleanup();
      } else if (mode === 'act') await browserContext.cleanup();
      if (isAgentBrowserContext(browserContext)) await stopAgentBrowserStream(message.taskId);
    };
    await withTimeout(cleanup(), CLEANUP_TIMEOUT_MS, () => {}).catch(error =>
      logger.error('Task cleanup failed or timed out:', error),
    );
    runtimeStore.getState().setExecutor(null);
    runtimeStore.getState().resetOverlay();
    if (activeTask === controller) {
      activeTask = null;
      activeOrigin = null;
    }
    hooks.onFinished?.(finalEvent?.state ?? null, finalEvent?.data.details ?? '');
    if (finalEvent) {
      const { details } = finalEvent.data;
      const attention = attentionEventForState(finalEvent.state);
      if (attention) void notifyTaskAttention(attention, details, origin);
      const failedOrCancelled = [ExecutionState.TASK_FAIL, ExecutionState.TASK_CANCEL].some(
        state => state === finalEvent.state,
      );
      if (failedOrCancelled && details && endsUnseen(origin)) {
        chatHistoryStore
          .addMessage(message.taskId, { actor: Actors.SYSTEM, content: details, timestamp: finalEvent.timestamp })
          .catch(error => logger.error('Failed to save why the task ended:', error));
      }
      postToPanel(finalEvent);
    }
  }
}
