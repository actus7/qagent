import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  origin: null as 'panel' | 'mcp' | 'schedule' | null,
  cancelActiveTask: vi.fn(async () => {}),
  hideOverlay: vi.fn(),
  state: { currentPort: null as unknown, setPort: vi.fn() },
}));

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
vi.mock('@extension/shared', () => ({
  isSidePanelCommandMessage: () => true,
  SIDE_PANEL_CONNECTION_PORT_NAME: 'side-panel-connection',
}));
vi.mock('../../overlay/overlayMessaging', () => ({ hideOverlay: mocks.hideOverlay }));
vi.mock('../../services/agent-panel', () => ({ openAgentPanel: vi.fn() }));
vi.mock('../commandRouter', () => ({ routeSidePanelCommand: vi.fn() }));
vi.mock('../../state/runtimeStore', () => ({
  runtimeStore: {
    getState: () => ({
      ...mocks.state,
      setPort: (port: unknown) => {
        mocks.state.currentPort = port;
      },
    }),
  },
}));
vi.mock('../../task/taskRunner', () => ({
  activeTaskOrigin: () => mocks.origin,
  cancelActiveTask: mocks.cancelActiveTask,
}));

const PANEL_URL = 'chrome-extension://ext-id/side-panel/index.html';

function connectPanel() {
  let onConnect: (port: unknown) => void = () => {};
  let onDisconnect: () => void = () => {};
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'ext-id',
      getURL: () => PANEL_URL,
      onConnect: { addListener: (listener: typeof onConnect) => (onConnect = listener) },
    },
  });
  const port = {
    name: 'side-panel-connection',
    sender: { id: 'ext-id', url: PANEL_URL },
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: (listener: typeof onDisconnect) => (onDisconnect = listener) },
    disconnect: vi.fn(),
  };
  return { port, register: () => onConnect(port), disconnect: () => onDisconnect() };
}

describe('side panel disconnect', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.state.currentPort = null;
  });

  async function closePanelWhileTaskRuns(origin: typeof mocks.origin) {
    mocks.origin = origin;
    const panel = connectPanel();
    const { registerSidePanelPortListener } = await import('../sidePanelPort');
    registerSidePanelPortListener();
    panel.register();
    panel.disconnect();
  }

  it('cancels a task the side panel started', async () => {
    await closePanelWhileTaskRuns('panel');

    expect(mocks.cancelActiveTask).toHaveBeenCalledTimes(1);
    expect(mocks.hideOverlay).toHaveBeenCalledTimes(1);
  });

  it.each(['mcp', 'schedule'] as const)('keeps a task started by %s running', async origin => {
    await closePanelWhileTaskRuns(origin);

    expect(mocks.cancelActiveTask).not.toHaveBeenCalled();
    expect(mocks.hideOverlay).not.toHaveBeenCalled();
  });
});
