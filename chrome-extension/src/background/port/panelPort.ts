import type { ExecutionPortEventMessage, SidePanelResponseMessage } from '@extension/shared';
import { runtimeStore } from '../state/runtimeStore';

type PanelMessageListener = (message: SidePanelResponseMessage) => void;

// In-process observers (e.g. the MCP bridge collecting a task's answer). They see every message, panel connected or not.
const listeners = new Set<PanelMessageListener>();

export function addPanelMessageListener(listener: PanelMessageListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A task-level event the background reports itself, outside the executor. */
export function systemTaskEvent(taskId: string, state: string, details = ''): ExecutionPortEventMessage {
  return {
    type: 'execution',
    actor: 'system',
    state,
    data: { taskId, step: 0, maxSteps: 0, details },
    timestamp: Date.now(),
  };
}

/**
 * Sends to the open side panels, without the in-process observers. The events of a task started in a panel go only to
 * that panel: another one with the same chat open would save the same lines to the history again.
 */
export function sendToPanelPorts(message: SidePanelResponseMessage): void {
  const { panelPorts, panelTask } = runtimeStore.getState();
  const isPanelTaskEvent = message.type === 'execution' && message.data.taskId === panelTask?.taskId;
  for (const port of panelPorts) {
    if (isPanelTaskEvent && port !== panelTask?.port) continue;
    try {
      port.postMessage(message);
    } catch {
      /* The panel may close while a cancelled request is settling. */
    }
  }
}

// Sends to the observers and the open side panels. Drops silently when no panel is connected.
export function postToPanel(message: SidePanelResponseMessage): void {
  for (const listener of listeners) {
    try {
      listener(message);
    } catch {
      /* A failing observer must not affect the panel or the task. */
    }
  }
  sendToPanelPorts(message);
}
