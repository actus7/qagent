import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { t } from '@extension/i18n';
import { Actors, type Message } from '@extension/storage';
import { EventType, ExecutionState, type AgentEvent } from '@src/types/event';
import { rejectTabCapture, resolveTabCapture } from '@src/lib/tab-capture';
import { publishWorkflowRecording } from '@src/store/workflowRecordingStore';
import {
  type BrowserFramePayload,
  type BrowserStatusPayload,
  isSidePanelResponseMessage,
  SIDE_PANEL_CONNECTION_PORT_NAME,
  type ExecutionPortEventMessage,
  type SidePanelCommandMessage,
  type SidePanelResponseMessage,
} from '@src/types/port';

// Debug cards are shown, never stored: persisting each one rewrote the whole session per log line.
const MAX_DEBUG_CARDS = 300;
const HEARTBEAT_INTERVAL_MS = 25000;

interface UseSidePanelConnectionArgs {
  /** `sessionId: null` shows the message without saving it to the chat history. */
  appendMessage: (message: Message, sessionId?: string | null) => void;
  handleTaskStateRef: MutableRefObject<(event: AgentEvent) => void>;
  toAgentEvent: (message: ExecutionPortEventMessage) => AgentEvent | null;
  chatDebugModeRef: MutableRefObject<boolean>;
  isTaskRunningRef: MutableRefObject<boolean>;
  /** Set while a sent message waits for its mode. */
  cancelPendingRef: MutableRefObject<(() => void) | null>;
  setInputEnabled: (value: boolean) => void;
  setShowStopButton: (value: boolean) => void;
  setIsProcessingSpeech: (value: boolean) => void;
  setInputText: (text: string) => void;
  setBrowserFrame: (frame: BrowserFramePayload | null) => void;
  setBrowserStatus: (status: BrowserStatusPayload) => void;
  onAssistantMessage: (message: SidePanelResponseMessage) => void;
  resetRunState: () => void;
}

const formatDebugPayload = (label: string, payload: unknown) => {
  return [`[DEBUG] ${label}`, JSON.stringify(payload, null, 2)].join('\n');
};

export const useSidePanelConnection = (args: UseSidePanelConnectionArgs) => {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const heartbeatIntervalRef = useRef<number | null>(null);
  const debugCardCountRef = useRef(0);
  // Port listeners outlive the render that created them, so they read the latest handlers from here.
  const latestRef = useRef(args);
  useEffect(() => {
    latestRef.current = args;
  });

  const appendDebugMessage = useCallback((label: string, payload: unknown, actor: Actors = Actors.SYSTEM) => {
    const { appendMessage, chatDebugModeRef } = latestRef.current;
    if (!chatDebugModeRef.current || debugCardCountRef.current >= MAX_DEBUG_CARDS) {
      return;
    }
    debugCardCountRef.current += 1;

    appendMessage(
      {
        actor,
        content: formatDebugPayload(label, payload),
        timestamp: Date.now(),
      },
      null,
    );
  }, []);

  const stopConnection = useCallback(() => {
    if (heartbeatIntervalRef.current) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
    if (portRef.current) {
      portRef.current.disconnect();
      portRef.current = null;
    }
  }, []);

  // `port.disconnect()` never fires our own onDisconnect, so every failure path that drops the port resets the UI through here
  const handleConnectionLost = useCallback(
    (reason: string) => {
      const latest = latestRef.current;
      appendDebugMessage('connection.closed', { reason });
      stopConnection();
      latest.setBrowserStatus({
        connected: false,
        authenticated: false,
        message: t('chat_browser_portDisconnected'),
      });
      latest.setBrowserFrame(null);
      latest.setIsProcessingSpeech(false);
      // No task exists yet: the message falls back to the local rule, connects again and starts it.
      if (latest.cancelPendingRef.current) return;
      if (latest.isTaskRunningRef.current) {
        // Shown at once and not saved: the background saves its own copy when it starts again.
        latest.appendMessage(
          {
            actor: Actors.SYSTEM,
            content: t('bg_task_interruptedByRestart'),
            kind: 'interrupted',
            timestamp: Date.now(),
          },
          null,
        );
      }
      latest.resetRunState();
      latest.setInputEnabled(true);
      latest.setShowStopButton(false);
    },
    [appendDebugMessage, stopConnection],
  );

  const ensureConnection = useCallback(() => {
    if (portRef.current) {
      return;
    }

    try {
      portRef.current = chrome.runtime.connect({ name: SIDE_PANEL_CONNECTION_PORT_NAME });
      appendDebugMessage('connection.open', { name: SIDE_PANEL_CONNECTION_PORT_NAME });

      portRef.current.onMessage.addListener((incomingMessage: unknown) => {
        const latest = latestRef.current;
        if (!isSidePanelResponseMessage(incomingMessage)) {
          appendDebugMessage('connection.message.invalid', incomingMessage);
          return;
        }

        const message = incomingMessage;
        if (message.type === 'assistant_delta') {
          latest.onAssistantMessage(message);
          return;
        }
        if (
          message.type !== EventType.EXECUTION &&
          message.type !== 'heartbeat_ack' &&
          message.type !== 'debug_log' &&
          message.type !== 'browser_frame'
        ) {
          appendDebugMessage('connection.message.incoming', message);
        }

        if (message.type === EventType.EXECUTION) {
          const event = latest.toAgentEvent(message);
          if (!event) {
            appendDebugMessage('connection.message.invalidExecutionEvent', message);
            return;
          }
          // Each task gets its own debug-card budget, so the end-of-task timing log is always shown.
          if (event.state === ExecutionState.TASK_START) debugCardCountRef.current = 0;
          latest.handleTaskStateRef.current(event);
        } else if (message.type === 'debug_log') {
          appendDebugMessage(
            `background.${message.entry?.namespace ?? 'unknown'}.${message.entry?.level ?? 'log'}`,
            message.entry ?? message,
          );
        } else if (message.type === 'browser_frame') {
          latest.setBrowserFrame(message.frame);
        } else if (message.type === 'workflow_recording') {
          publishWorkflowRecording(message.snapshot);
        } else if (message.type === 'browser_status') {
          latest.setBrowserStatus(message.status);
        } else if (message.type === 'tab_capture') {
          resolveTabCapture(message.dataUrl);
        } else if (message.type === 'error') {
          rejectTabCapture(message.error);
          latest.appendMessage({
            actor: Actors.SYSTEM,
            content: message.error || t('errors_unknown'),
            timestamp: Date.now(),
          });
          // An error does not end a running task; its TASK_OK/TASK_FAIL/TASK_CANCEL event does
          if (!latest.isTaskRunningRef.current) {
            latest.setInputEnabled(true);
            latest.setShowStopButton(false);
          }
        } else if (message.type === 'success') {
          if (message.msg) {
            latest.appendMessage({
              actor: Actors.SYSTEM,
              content: message.msg,
              timestamp: Date.now(),
            });
          }
        } else if (message.type === 'speech_to_text_result') {
          if (message.text) {
            latest.setInputText(message.text);
          }
          latest.setIsProcessingSpeech(false);
        } else if (message.type === 'speech_to_text_error') {
          latest.appendMessage({
            actor: Actors.SYSTEM,
            content: message.error || t('chat_stt_recognitionFailed'),
            timestamp: Date.now(),
          });
          latest.setIsProcessingSpeech(false);
        } else if (message.type === 'heartbeat_ack') {
          // Keep-alive only: a chat card every 25 s buries the real debug events
        } else {
          appendDebugMessage('connection.message.unhandled', message);
        }
      });

      portRef.current.onDisconnect.addListener(() => {
        handleConnectionLost(chrome.runtime.lastError?.message ?? 'port disconnected');
      });

      if (heartbeatIntervalRef.current) {
        clearInterval(heartbeatIntervalRef.current);
      }

      heartbeatIntervalRef.current = window.setInterval(() => {
        if (portRef.current?.name === SIDE_PANEL_CONNECTION_PORT_NAME) {
          try {
            portRef.current.postMessage({ type: 'heartbeat' });
          } catch (error) {
            console.error('Heartbeat failed:', error);
            handleConnectionLost(`heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        } else {
          handleConnectionLost('heartbeat found no open port');
        }
      }, HEARTBEAT_INTERVAL_MS);
    } catch (error) {
      console.error('Failed to establish connection:', error);
      appendDebugMessage('connection.open.failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      latestRef.current.appendMessage({
        actor: Actors.SYSTEM,
        content: t('errors_conn_serviceWorker'),
        timestamp: Date.now(),
      });
      portRef.current = null;
    }
  }, [appendDebugMessage, handleConnectionLost]);

  const sendMessage = useCallback(
    (message: SidePanelCommandMessage) => {
      appendDebugMessage('connection.message.outgoing', message);
      if (portRef.current?.name !== SIDE_PANEL_CONNECTION_PORT_NAME) {
        appendDebugMessage('connection.message.outgoing.failed', {
          error: 'No valid connection available',
          message,
        });
        throw new Error('No valid connection available');
      }
      try {
        portRef.current.postMessage(message);
      } catch (error) {
        console.error('Failed to send message:', error);
        const errorText = error instanceof Error ? error.message : String(error);
        appendDebugMessage('connection.message.outgoing.failed', {
          error: errorText,
          message,
        });
        handleConnectionLost(`send failed: ${errorText}`);
        throw error;
      }
    },
    [appendDebugMessage, handleConnectionLost],
  );

  return {
    ensureConnection,
    stopConnection,
    sendMessage,
  };
};

export type SidePanelConnection = ReturnType<typeof useSidePanelConnection>;
