import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SidePanelCommandMessage } from '@extension/shared';
import { postToPanel } from '../panelPort';
import { registerSidePanelPortListener } from '../sidePanelPort';
import { isPanelConnected, runtimeStore } from '../../state/runtimeStore';

const PANEL_URL = 'chrome-extension://ext-id/side-panel/index.html';

const mocks = vi.hoisted(() => {
  // sidePanelPort reads the panel URL when it is imported.
  vi.stubGlobal('chrome', { runtime: { getURL: () => 'chrome-extension://ext-id/side-panel/index.html' } });
  return {
    browserBusy: false,
    cancelActiveTask: vi.fn(async () => {}),
    hideOverlay: vi.fn(),
    routeSidePanelCommand: vi.fn(async () => {}),
  };
});

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
vi.mock('@extension/shared', () => ({
  isSidePanelCommandMessage: () => true,
  SIDE_PANEL_CONNECTION_PORT_NAME: 'side-panel-connection',
}));
vi.mock('../../overlay/overlayMessaging', () => ({ hideOverlay: mocks.hideOverlay }));
vi.mock('../../services/agent-panel', () => ({ openAgentPanel: vi.fn() }));
vi.mock('../commandRouter', () => ({ routeSidePanelCommand: mocks.routeSidePanelCommand }));
vi.mock('../../task/taskRunner', () => ({
  cancelActiveTask: mocks.cancelActiveTask,
  isBrowserBusy: () => mocks.browserBusy,
}));

let connect: (port: unknown) => void;

function openPanel() {
  let onMessage: (message: unknown) => Promise<void> = async () => {};
  let onDisconnect: () => void = () => {};
  const postMessage = vi.fn();
  connect({
    name: 'side-panel-connection',
    sender: { id: 'ext-id', url: PANEL_URL },
    postMessage,
    onMessage: { addListener: (listener: typeof onMessage) => (onMessage = listener) },
    onDisconnect: { addListener: (listener: typeof onDisconnect) => (onDisconnect = listener) },
    disconnect: vi.fn(),
  });
  return { postMessage, send: (message: SidePanelCommandMessage) => onMessage(message), close: () => onDisconnect() };
}

/** Starts a task from the panel that stays running until `finish` is called. */
function startTask(panel: ReturnType<typeof openPanel>, taskId: string) {
  let finish: () => void = () => {};
  mocks.routeSidePanelCommand.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
  const done = panel.send({ type: 'new_task', task: 'Click Go', taskId, tabId: 7 });
  mocks.browserBusy = true;
  return async () => {
    finish();
    await done;
    mocks.browserBusy = false;
  };
}

const executionEvent = (taskId: string) => ({
  type: 'execution' as const,
  actor: 'navigator',
  state: 'act.start',
  data: { taskId, step: 1, maxSteps: 100, details: 'click' },
  timestamp: 1,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.browserBusy = false;
  runtimeStore.getState().reset();
  vi.stubGlobal('chrome', {
    runtime: { id: 'ext-id', onConnect: { addListener: (listener: typeof connect) => (connect = listener) } },
  });
  registerSidePanelPortListener();
});

describe('several side panels', () => {
  it('keeps the first panel receiving messages after a second one connects', () => {
    const first = openPanel();
    const second = openPanel();
    const answer = { type: 'assistant_delta', taskId: 't1', streamId: 's', content: 'Hi', finished: true } as const;

    postToPanel(answer);

    expect(first.postMessage).toHaveBeenCalledWith(answer);
    expect(second.postMessage).toHaveBeenCalledWith(answer);
  });

  it('stays connected until the last panel closes', () => {
    const first = openPanel();
    const second = openPanel();

    first.close();
    expect(isPanelConnected()).toBe(true);
    second.close();
    expect(isPanelConnected()).toBe(false);
  });

  it('cancels a task only when the panel that started it closes', async () => {
    const owner = openPanel();
    const other = openPanel();
    startTask(owner, 't1');

    other.close();
    expect(mocks.cancelActiveTask).not.toHaveBeenCalled();
    expect(mocks.hideOverlay).not.toHaveBeenCalled();

    owner.close();
    expect(mocks.cancelActiveTask).toHaveBeenCalledTimes(1);
    expect(mocks.hideOverlay).toHaveBeenCalledTimes(1);
  });

  it('sends the events of a panel task only to the panel that started it', () => {
    const owner = openPanel();
    const other = openPanel();
    startTask(owner, 't1');

    postToPanel(executionEvent('t1'));
    postToPanel(executionEvent('scheduled'));

    expect(owner.postMessage.mock.calls.map(([message]) => message.data.taskId)).toEqual(['t1', 'scheduled']);
    expect(other.postMessage.mock.calls.map(([message]) => message.data.taskId)).toEqual(['scheduled']);
  });

  it('leaves tasks alone when a panel closes after its own task ended', async () => {
    const panel = openPanel();
    const finish = startTask(panel, 't1');
    await finish();
    mocks.browserBusy = true; // an MCP or scheduled task

    panel.close();

    expect(mocks.cancelActiveTask).not.toHaveBeenCalled();
    expect(mocks.hideOverlay).not.toHaveBeenCalled();
  });
});

describe('task commands from a panel', () => {
  it.each(['cancel_task', 'pause_task', 'resume_task'] as const)(
    'ignores %s from a panel that did not start the running task',
    async type => {
      const panel = openPanel();
      mocks.browserBusy = true; // an MCP or scheduled task

      await panel.send({ type });

      expect(mocks.routeSidePanelCommand).not.toHaveBeenCalled();
    },
  );

  it('routes the stop of the panel that started the task', async () => {
    const panel = openPanel();
    startTask(panel, 't1');

    await panel.send({ type: 'cancel_task' });

    expect(mocks.routeSidePanelCommand).toHaveBeenLastCalledWith({ type: 'cancel_task' }, expect.any(Function));
  });

  it.each([
    { type: 'new_task', task: 'Click Go', taskId: 't2', tabId: 7 },
    { type: 'follow_up_task', task: 'Click Go', taskId: 't2', tabId: 7 },
    { type: 'replay', task: 'Click Go', taskId: 't2', tabId: 7, historySessionId: 'old' },
  ] as const)('ends a refused $type as failed, so the panel unlocks', async message => {
    const owner = openPanel();
    const refused = openPanel();
    startTask(owner, 't1');
    mocks.routeSidePanelCommand.mockRejectedValueOnce(new Error('bg_task_busy'));

    await refused.send(message);

    expect(refused.postMessage).toHaveBeenCalledTimes(1);
    expect(refused.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'execution',
        actor: 'system',
        state: 'task.fail',
        data: { taskId: 't2', step: 0, maxSteps: 0, details: 'bg_task_busy' },
      }),
    );
    // The refused panel must not take over the running task.
    refused.close();
    expect(mocks.cancelActiveTask).not.toHaveBeenCalled();
  });

  it('still reports the failure of any other command as an error', async () => {
    const panel = openPanel();
    mocks.routeSidePanelCommand.mockRejectedValueOnce(new Error('boom'));

    await panel.send({ type: 'state' });

    expect(panel.postMessage).toHaveBeenCalledWith({ type: 'error', error: 'boom' });
  });
});
