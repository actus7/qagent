import { useRef, type MutableRefObject } from 'react';
import { Actors, chatHistoryStore } from '@extension/storage';
import { inferMode, type AssistantAttachment, type AssistantMode } from '@extension/shared';
import type { assistantCopy } from '../lib/assistant-copy';
import type { AppendMessage } from '../lib/sidepanel-events';
import type { AssistantWorkspace } from './useAssistantWorkspace';
import { t } from '@extension/i18n';
import type { SidePanelConnection } from './useSidePanelConnection';
import { isChatCommand } from './useChatCommands';
import type { TaskRunState } from './useTaskRunState';
import { useSidePanelActions } from './useSidePanelSelectors';

const SESSION_TITLE_MAX_LENGTH = 50;

interface UseTaskSubmissionArgs {
  workspace: AssistantWorkspace;
  copy: ReturnType<typeof assistantCopy>;
  connection: SidePanelConnection;
  sessionIdRef: MutableRefObject<string | null>;
  cancelPendingRef: MutableRefObject<(() => void) | null>;
  appendMessage: AppendMessage;
  handleCommand: (command: string) => Promise<boolean>;
  runState: TaskRunState;
  inputEnabled: boolean;
  showStopButton: boolean;
  hasConfiguredModels: boolean | null;
  isFollowUpMode: boolean;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The background picks the mode (heuristic, Jev or the user's model); the heuristic alone is the local fallback.
async function requestMode(
  text: string,
  previous: AssistantMode,
  modelAgent: 'navigator' | 'planner',
): Promise<AssistantMode> {
  try {
    const response = (await chrome.runtime.sendMessage({ type: 'qagent:infer-mode', text, previous, modelAgent })) as
      { mode?: AssistantMode } | undefined;
    if (response?.mode) return response.mode;
  } catch (error) {
    console.error('Mode inference failed, using the heuristic', errorText(error));
  }
  return inferMode(text, previous);
}

/** Sends composer input as a new task, a follow-up task, or a slash command, and cancels running tasks. */
export const useTaskSubmission = ({
  workspace,
  copy,
  connection,
  sessionIdRef,
  cancelPendingRef,
  appendMessage,
  handleCommand,
  runState,
  inputEnabled,
  showStopButton,
  hasConfiguredModels,
  isFollowUpMode,
}: UseTaskSubmissionArgs) => {
  const { setShowSetupRequiredModal, setInputEnabled, setShowStopButton, setCurrentSessionId, setIsHistoricalSession } =
    useSidePanelActions();
  const { setLastEvent, setIsPaused, setIsStopping } = runState;
  const { ensureConnection, sendMessage, stopConnection } = connection;

  const lastModeRef = useRef<AssistantMode>('chat');

  const createTaskSession = async (titleText: string) => {
    const isLong = titleText.length > SESSION_TITLE_MAX_LENGTH;
    const title = titleText.substring(0, SESSION_TITLE_MAX_LENGTH) + (isLong ? '...' : '');
    const newSession = await chatHistoryStore.createSession(title);
    setCurrentSessionId(newSession.id);
    sessionIdRef.current = newSession.id;
  };

  const dispatchTask = async (
    taskId: string,
    text: string,
    tabId: number,
    attachments: AssistantAttachment[],
    mode: AssistantMode,
  ) => {
    const options = {
      mode,
      tabIds: workspace.selectedTabs.map(tab => tab.id),
      modelAgent: workspace.modelAgent,
    };
    const attachmentsPart = attachments.length > 0 ? { attachments } : {};
    if (isFollowUpMode) {
      await sendMessage({ type: 'follow_up_task', task: text, taskId, tabId, options, ...attachmentsPart });
    } else {
      await sendMessage({ type: 'new_task', task: text, taskId, tabId, options, ...attachmentsPart });
    }
  };

  const handleSendMessage = async (
    text: string,
    displayText?: string,
    attachments: AssistantAttachment[] = [],
    /** Skips the classification when the user already chose what to do. */
    forcedMode?: AssistantMode,
  ): Promise<boolean> => {
    const trimmedText = text.trim();

    if ((!trimmedText && attachments.length === 0) || !inputEnabled || showStopButton) return false;
    if (!hasConfiguredModels) {
      setShowSetupRequiredModal(true);
      return false;
    }

    if (isChatCommand(trimmedText)) {
      const wasHandled = await handleCommand(trimmedText);
      if (wasHandled) return true;
    }

    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabId = tabs[0]?.id;
      if (!tabId) {
        throw new Error(t('errors_noActiveTab'));
      }
      // Checked before the message is saved: the text goes back to the composer, and a retry must not repeat it.
      if (
        workspace.selectedTabs.length === 0 &&
        (forcedMode ?? inferMode(trimmedText, lastModeRef.current)) === 'act'
      ) {
        throw new Error(copy.noActive);
      }
      setInputEnabled(false);
      setShowStopButton(true);
      const stopped = new Promise<null>(resolve => {
        cancelPendingRef.current = () => resolve(null);
      });

      // The message shows before the mode is classified: classifying can wait on a model call, and the user must
      // see their message at once.
      if (!sessionIdRef.current) {
        await createTaskSession(displayText || text);
      }
      await appendMessage(
        {
          actor: Actors.USER,
          content: displayText || text, // Use display text for chat UI, full text for background service
          timestamp: Date.now(),
        },
        sessionIdRef.current,
      );

      const mode = await Promise.race([
        stopped,
        forcedMode ?? requestMode(trimmedText, lastModeRef.current, workspace.modelAgent),
      ]);
      cancelPendingRef.current = null;
      if (mode === null) {
        setInputEnabled(true);
        setShowStopButton(false);
        void appendMessage({ actor: Actors.SYSTEM, content: t('bg_task_interrupted'), timestamp: Date.now() });
        return true;
      }
      if (mode === 'act' && workspace.selectedTabs.length === 0) throw new Error(copy.noActive);
      lastModeRef.current = mode;
      workspace.setMode(mode);

      setIsHistoricalSession(false);
      setLastEvent(null);
      setIsPaused(false);
      setIsStopping(false);

      const taskId = sessionIdRef.current;
      if (!taskId) {
        throw new Error('Task session ID is not available');
      }

      ensureConnection();
      await dispatchTask(taskId, text, tabId, attachments, mode);
    } catch (err) {
      cancelPendingRef.current = null;
      console.error('Task error', errorText(err));
      appendMessage({
        actor: Actors.SYSTEM,
        content: errorText(err),
        timestamp: Date.now(),
      });
      setInputEnabled(true);
      setShowStopButton(false);
      stopConnection();
      return false;
    }
    return true;
  };

  const handleStopTask = async () => {
    if (cancelPendingRef.current) {
      cancelPendingRef.current();
      return;
    }
    try {
      setIsStopping(true);
      ensureConnection();
      await sendMessage({
        type: 'cancel_task',
      });
    } catch (err) {
      console.error('cancel_task error', errorText(err));
      setIsStopping(false);
      // Without a port the task cannot be stopped from here, so the composer must not stay locked on "running"
      setInputEnabled(true);
      setShowStopButton(false);
      appendMessage({
        actor: Actors.SYSTEM,
        content: errorText(err),
        timestamp: Date.now(),
      });
    }
  };

  return { handleSendMessage, handleStopTask };
};
