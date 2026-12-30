import { useCallback, type MutableRefObject } from 'react';
import { Actors, mcpBridgeStore } from '@extension/storage';
import { ExecutionState, type AgentEvent } from '@src/types/event';
import { formatDebugEvent, planTaskDisplay, type AppendMessage } from '../lib/sidepanel-events';
import type { TaskRunState } from './useTaskRunState';
import { useSidePanelActions } from './useSidePanelSelectors';

interface UseTaskEventHandlerArgs {
  appendMessage: AppendMessage;
  sessionIdRef: MutableRefObject<string | null>;
  chatDebugMode: boolean;
  progressMessage: string;
  runState: TaskRunState;
}

const TERMINAL_TASK_STATES: ExecutionState[] = [
  ExecutionState.TASK_OK,
  ExecutionState.TASK_FAIL,
  ExecutionState.TASK_CANCEL,
];

/** Applies the UI state changes triggered by a task-level (SYSTEM actor) event. */
const useSystemStateEffects = () => {
  const { setIsHistoricalSession, setIsFollowUpMode, setInputEnabled, setShowStopButton } = useSidePanelActions();

  return useCallback(
    (state: ExecutionState) => {
      switch (state) {
        case ExecutionState.TASK_START:
          // Reset historical session flag when a new task starts
          setIsHistoricalSession(false);
          break;
        case ExecutionState.TASK_OK:
        case ExecutionState.TASK_FAIL:
          setIsFollowUpMode(true);
          setInputEnabled(true);
          setShowStopButton(false);
          break;
        case ExecutionState.TASK_CANCEL:
          setIsFollowUpMode(false);
          setInputEnabled(true);
          setShowStopButton(false);
          break;
        default:
          break;
      }
    },
    [setIsFollowUpMode, setIsHistoricalSession, setInputEnabled, setShowStopButton],
  );
};

/** Turns execution events from the background into chat messages and task UI state. */
export const useTaskEventHandler = ({
  appendMessage,
  sessionIdRef,
  chatDebugMode,
  progressMessage,
  runState,
}: UseTaskEventHandlerArgs) => {
  const { setMessages } = useSidePanelActions();
  const applySystemState = useSystemStateEffects();
  const { setLastEvent, setIsStopping, setCanPause, setIsPaused, setTakeover, setQuestion } = runState;

  return useCallback(
    (event: AgentEvent) => {
      const { actor, state, timestamp, data } = event;
      if (data?.taskId !== sessionIdRef.current) return;
      setLastEvent(event);
      if (state === ExecutionState.TASK_START) {
        // The daemon cannot pause a CLI agent: offering it would say "paused" while the agent keeps acting.
        mcpBridgeStore
          .getConfig()
          .then(({ cliAgent }) => setCanPause(cliAgent === 'off'))
          .catch(error => console.error('Failed to read the CLI agent setting:', error));
      }
      if (TERMINAL_TASK_STATES.includes(state)) {
        setIsStopping(false);
        setCanPause(false);
        setIsPaused(false);
        setTakeover(null);
        setQuestion(null);
        setMessages(previous => previous.filter(item => item.content !== progressMessage));
      }
      // The background is the source of truth for pause state; the local toggle is only optimistic
      if (state === ExecutionState.TASK_PAUSE) setIsPaused(true);
      if (state === ExecutionState.TASK_RESUME) setIsPaused(false);
      if (state === ExecutionState.TASK_PAUSE && data?.takeover) {
        setTakeover({ source: 'agent', message: data.takeover.message });
      }
      if (state === ExecutionState.TASK_RESUME) setTakeover(null);
      if (state === ExecutionState.ACT_START && data?.question) setQuestion(data.question);

      const content = data?.details;
      const plan = planTaskDisplay(actor, state, content);
      if (!plan.ok) {
        console.error(plan.error, plan.detail);
        return;
      }
      if (actor === Actors.SYSTEM) applySystemState(state);

      if (!plan.skip) {
        appendMessage({
          actor,
          content: content || '',
          timestamp: timestamp,
          kind: actor === Actors.SYSTEM ? undefined : 'activity',
        });
      }

      if (plan.displayProgress) {
        appendMessage({
          actor,
          content: progressMessage,
          timestamp: timestamp,
        });
      }

      if (chatDebugMode) {
        appendMessage(
          {
            actor,
            content: formatDebugEvent(event),
            timestamp: timestamp,
          },
          null,
        );
      }
    },
    [
      appendMessage,
      applySystemState,
      chatDebugMode,
      progressMessage,
      sessionIdRef,
      setCanPause,
      setIsPaused,
      setIsStopping,
      setLastEvent,
      setMessages,
      setTakeover,
      setQuestion,
    ],
  );
};
