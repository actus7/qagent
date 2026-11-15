import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SharedModule from '@extension/shared';

const mocks = vi.hoisted(() => ({
  busy: false,
  origin: null as string | null,
  cancel: vi.fn(async () => {}),
  route: vi.fn(async () => {}),
}));

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
vi.mock('@extension/shared', async importOriginal => ({
  ...(await importOriginal<typeof SharedModule>()),
  hasManagedRestrictions: () => false,
}));
vi.mock('../../browser/util', () => ({ sleep: async () => {} }));
vi.mock('../../browser/page-telemetry', () => ({ redactUrl: (url: string) => url }));
vi.mock('../../port/panelPort', () => ({ addPanelMessageListener: () => () => {} }));
vi.mock('../../port/commandRouter', () => ({ routeSidePanelCommand: mocks.route }));
vi.mock('../../state/runtimeStore', () => ({ runtimeStore: { getState: () => ({ currentPort: null }) } }));
vi.mock('../../state/managedPolicyState', () => ({ getManagedPolicy: () => ({}) }));
vi.mock('../managedPolicy', () => ({ loadManagedPolicy: async () => ({}) }));
vi.mock('../mcpBridge/actionRunner', () => ({ listBridgeActions: vi.fn(), runBridgeAction: vi.fn() }));
vi.mock('../mcpBridge/taskCollector', () => ({
  createTaskCollector: () => ({ observe: vi.fn(), result: () => ({ ok: true }) }),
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

    await expect(handleBridgeRequest({ method: 'get_status' } as never)).resolves.toMatchObject({ busy: true });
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

describe('MCP cancel_task', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('leaves a panel task alone when the bridge cancels a timed-out MCP task', async () => {
    mocks.origin = 'panel';

    await expect(handleBridgeRequest({ method: 'cancel_task', params: { origin: 'mcp' } } as never)).resolves.toEqual({
      cancelled: false,
    });
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it('cancels the running task when no origin is given (qagent_cancel_task)', async () => {
    mocks.origin = 'panel';

    await expect(handleBridgeRequest({ method: 'cancel_task', params: {} } as never)).resolves.toEqual({
      cancelled: true,
    });
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
  });
});
