import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SharedModule from '@extension/shared';

const mocks = vi.hoisted(() => ({
  busy: false,
  origin: null as string | null,
  outcome: { status: 'completed', answer: 'Done.', error: null, steps: [] } as Record<string, unknown>,
  cancel: vi.fn(async () => {}),
  route: vi.fn(async () => {}),
}));

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
vi.mock('@extension/shared', async importOriginal => ({
  ...(await importOriginal<typeof SharedModule>()),
  hasManagedRestrictions: () => false,
}));
vi.mock('../../browser/tab-ready', () => ({ waitForTabReady: async () => {} }));
vi.mock('../../browser/page-telemetry', () => ({ redactUrl: (url: string) => url }));
vi.mock('../../port/panelPort', () => ({ addPanelMessageListener: () => () => {} }));
vi.mock('../../port/commandRouter', () => ({ routeSidePanelCommand: mocks.route }));
vi.mock('../../state/runtimeStore', () => ({ isPanelConnected: () => true }));
vi.mock('../../state/managedPolicyState', () => ({ getManagedPolicy: () => ({}) }));
vi.mock('../managedPolicy', () => ({ loadManagedPolicy: async () => ({}) }));
vi.mock('../mcpBridge/actionRunner', () => ({
  cancelQueuedAction: (callId: string) => callId === 'queued',
  defaultTabId: async () => 7,
  listBridgeActions: vi.fn(),
  runBridgeAction: vi.fn(),
}));
vi.mock('../mcpBridge/selfUpdate', () => ({
  canReload: async () => undefined,
  noteClientCall: () => {},
  reloadWhenIdle: async () => ({ reloading: false }),
}));
vi.mock('../mcpBridge/taskCollector', () => ({
  createTaskCollector: () => ({ observe: vi.fn(), result: () => mocks.outcome }),
}));
vi.mock('../../task/taskRunner', () => {
  class TaskBusyError extends Error {}
  return {
    TaskBusyError,
    activeTaskOrigin: () => mocks.origin,
    cancelActiveTask: mocks.cancel,
    isBrowserBusy: () => mocks.busy,
  };
});

import { handleBridgeRequest } from '../mcpBridge/handlers';
import { TaskBusyError } from '../../task/taskRunner';

const runTask = { method: 'run_task', params: { task: 'open the pricing page' } } as const;

describe('MCP run_task busy handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.busy = false;
    mocks.origin = null;
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '0.0.0' }) },
      tabs: { query: vi.fn(async () => [{ id: 7 }]) },
    });
  });

  it('answers TASK_BUSY while any task or MCP action owns the browser', async () => {
    mocks.busy = true;

    await expect(handleBridgeRequest(runTask as never)).rejects.toMatchObject({ code: 'TASK_BUSY' });
    expect(mocks.route).not.toHaveBeenCalled();
  });

  it('maps a busy refusal from the task runner to TASK_BUSY, not TASK_START_FAILED', async () => {
    mocks.route.mockRejectedValueOnce(new TaskBusyError());

    await expect(handleBridgeRequest(runTask as never)).rejects.toMatchObject({ code: 'TASK_BUSY' });
  });

  it('starts the task with the mcp origin so closing the panel does not cancel it', async () => {
    await handleBridgeRequest(runTask as never);

    expect(mocks.route).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'new_task' }),
      expect.any(Function),
      'mcp',
    );
  });

  it('reports busy in get_status while the browser is owned', async () => {
    mocks.busy = true;

    await expect(handleBridgeRequest({ method: 'get_status' } as never)).resolves.toMatchObject({
      busy: true,
      sidePanelConnected: true,
    });
  });

  it('refuses a second run_task while the first is still opening its tab', async () => {
    let openTab: () => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '0.0.0' }) },
      tabs: {
        query: vi.fn(() => new Promise(resolve => (openTab = () => resolve([{ id: 7 }])))),
      },
    });

    const first = handleBridgeRequest(runTask as never);
    await expect(handleBridgeRequest(runTask as never)).rejects.toMatchObject({ code: 'TASK_BUSY' });
    openTab();
    await first;
    expect(mocks.route).toHaveBeenCalledTimes(1);
  });
});

describe('MCP get_status task report', () => {
  const status = () => handleBridgeRequest({ method: 'get_status' } as never) as Promise<Record<string, unknown>>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.busy = false;
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '0.0.0' }) },
      tabs: { query: vi.fn(async () => [{ id: 7 }]) },
    });
  });

  it('names the running task, then keeps how it ended', async () => {
    let finish: () => void = () => {};
    mocks.route.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
    const run = handleBridgeRequest(runTask as never) as Promise<{ taskId: string }>;
    await vi.waitFor(() => expect(mocks.route).toHaveBeenCalled());

    const running = await status();
    expect(running.currentTask).toEqual({ taskId: expect.any(String), state: 'running' });

    finish();
    const { taskId } = await run;
    const ended = await status();
    expect(ended).not.toHaveProperty('currentTask');
    expect(ended.lastTask).toEqual({ taskId, state: 'completed', answer: 'Done.' });
  });

  it('reports a task that could not start as failed, and a refused one not at all', async () => {
    mocks.route.mockRejectedValueOnce(new Error('No model configured'));
    await expect(handleBridgeRequest(runTask as never)).rejects.toMatchObject({ code: 'TASK_START_FAILED' });
    const failed = (await status()).lastTask;
    expect(failed).toMatchObject({ state: 'failed', error: 'No model configured' });

    mocks.route.mockRejectedValueOnce(new TaskBusyError());
    await expect(handleBridgeRequest(runTask as never)).rejects.toMatchObject({ message: 'bg_mcp_taskBusy' });
    expect((await status()).lastTask).toEqual(failed);
  });
});

describe('MCP list_tabs', () => {
  it('marks the default tab, shows one still opening and masks credentials in titles', async () => {
    vi.stubGlobal('chrome', {
      tabs: {
        query: vi.fn(async () => [
          { id: 7, windowId: 1, active: true, url: 'https://a.test/', title: 'key sk-live-abcdef0123456789' },
          { id: 8, windowId: 1, active: false, url: '', pendingUrl: 'https://b.test/' },
          { id: 9, windowId: 1, active: false, url: 'chrome://settings/' },
        ]),
      },
    });

    await expect(handleBridgeRequest({ method: 'list_tabs' } as never)).resolves.toEqual({
      tabs: [
        { id: 7, windowId: 1, active: true, default: true, title: 'key [REDACTED]', url: 'https://a.test/' },
        { id: 8, windowId: 1, active: false, title: '', url: 'https://b.test/' },
      ],
    });
  });
});

describe('MCP cancel_task', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.busy = false;
  });

  it('waits for the browser to be free before it answers', async () => {
    mocks.busy = true;
    setTimeout(() => (mocks.busy = false), 20);

    await expect(handleBridgeRequest({ method: 'cancel_task', params: {} } as never)).resolves.toEqual({
      cancelled: true,
      busy: false,
    });
  });

  it('says so when the browser is still busy after the wait', async () => {
    vi.useFakeTimers();
    mocks.busy = true;

    const cancel = handleBridgeRequest({ method: 'cancel_task', params: {} } as never);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(cancel).resolves.toEqual({ cancelled: true, busy: true });
    vi.useRealTimers();
  });

  it('leaves a panel task alone when the bridge cancels a timed-out MCP task', async () => {
    mocks.origin = 'panel';

    await expect(handleBridgeRequest({ method: 'cancel_task', params: { origin: 'mcp' } } as never)).resolves.toEqual({
      cancelled: false,
    });
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it('drops only the queued action when a callId is given', async () => {
    mocks.origin = 'mcp';
    const cancel = (callId: string) => handleBridgeRequest({ method: 'cancel_task', params: { callId } } as never);

    await expect(cancel('queued')).resolves.toEqual({ cancelled: true });
    await expect(cancel('running')).resolves.toEqual({ cancelled: false });
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it('stops a task that is still opening its tab, before it starts', async () => {
    mocks.origin = null;
    let openTab: () => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '0.0.0' }) },
      tabs: { query: vi.fn(() => new Promise(resolve => (openTab = () => resolve([{ id: 7 }])))) },
    });

    const run = handleBridgeRequest(runTask as never);
    const cancel = handleBridgeRequest({ method: 'cancel_task', params: { origin: 'mcp' } } as never);
    openTab();

    await expect(run).resolves.toMatchObject({ status: 'cancelled', answer: null });
    await expect(cancel).resolves.toEqual({ cancelled: true, busy: false });
    expect(mocks.route).not.toHaveBeenCalled();
    await expect(handleBridgeRequest({ method: 'get_status' } as never)).resolves.toMatchObject({
      lastTask: { state: 'cancelled' },
    });
  });

  it('cancels the running task when no origin is given (qagent_cancel_task)', async () => {
    mocks.origin = 'panel';

    await expect(handleBridgeRequest({ method: 'cancel_task', params: {} } as never)).resolves.toEqual({
      cancelled: true,
      busy: false,
    });
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
  });
});
