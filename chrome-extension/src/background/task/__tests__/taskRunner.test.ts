import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SidePanelTaskCommand } from '@extension/shared';
import type * as Storage from '@extension/storage';
import type { CliTaskOutcome } from '../../services/mcpBridge/cliTask';
import type { PanelTask } from '../../state/runtimeStore';
import { runtimeStore } from '../../state/runtimeStore';
import { cancelActiveTask, pauseActiveTask, runAssistantTask } from '../taskRunner';

const mocks = vi.hoisted(() => ({
  addMessage: vi.fn(async () => {}),
  clearRunningTask: vi.fn(async () => {}),
  saveRunningTask: vi.fn(async () => {}),
  cliRunner: null as 'claude' | null,
  loadAssistantModel: vi.fn(),
  notifyTaskAttention: vi.fn(async () => {}),
  postToPanel: vi.fn(),
  runCliAgentTask: vi.fn(),
  streamBrowserAnswer: vi.fn(async () => {}),
}));

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
vi.mock('@extension/storage', async importOriginal => ({
  ...(await importOriginal<typeof Storage>()),
  chatHistoryStore: { addMessage: mocks.addMessage },
}));
vi.mock('../../browser/scoped-context', () => ({ default: class {} }));
vi.mock('../../overlay/overlayMessaging', () => ({ showOverlay: vi.fn(), hideOverlay: vi.fn() }));
vi.mock('../../port/panelPort', async importOriginal => ({
  ...(await importOriginal<object>()),
  postToPanel: mocks.postToPanel,
}));
vi.mock('../../services/browser-assistant', () => ({
  loadConversationContext: vi.fn(),
  streamBrowserAnswer: mocks.streamBrowserAnswer,
}));
vi.mock('../../services/conversation-compaction', () => ({ compactIfNeeded: async () => false }));
vi.mock('../../services/task-notifications', () => ({
  attentionEventForState: (state: string) => (state === 'task.fail' ? 'failed' : null),
  notifyTaskAttention: mocks.notifyTaskAttention,
}));
vi.mock('../../services/assistant-model', () => ({ loadAssistantModel: mocks.loadAssistantModel }));
vi.mock('../../services/managedPolicy', () => ({
  assertManagedProvidersAllowed: async () => {},
  loadManagedPolicy: async () => ({}),
}));
vi.mock('../../services/tab-groups', () => ({ taskTabGroups: { start: vi.fn(), finish: vi.fn(async () => {}) } }));
vi.mock('../../services/mcpBridge/cliTask', () => ({
  runCliAgentTask: mocks.runCliAgentTask,
  selectedCliRunner: async () => mocks.cliRunner,
}));
vi.mock('../../state/browserSession', () => ({
  browserContext: { cleanup: async () => {} },
  isAgentBrowserContext: () => false,
}));
vi.mock('../agentBrowserControl', () => ({}));
vi.mock('../runState', () => ({
  clearRunningTask: mocks.clearRunningTask,
  saveRunningTask: mocks.saveRunningTask,
  startServiceWorkerKeepAlive: () => () => {},
}));
vi.mock('../setupExecutor', () => ({ setupExecutor: vi.fn() }));

const command = (mode: 'chat' | 'act'): SidePanelTaskCommand => ({
  task: 'Click Go',
  taskId: 'session-1',
  tabId: 7,
  options: { mode, tabIds: [7] },
});

const ownedBy = (port: object | null) =>
  runtimeStore.setState({ panelTask: { taskId: 'session-1', port } as PanelTask });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cliRunner = null;
  runtimeStore.getState().reset();
});

it('records a chat answer while it runs, so a dead worker can say it was interrupted', async () => {
  mocks.streamBrowserAnswer.mockImplementationOnce(async () => {
    expect(mocks.saveRunningTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'session-1', mode: 'chat' }));
    expect(mocks.clearRunningTask).not.toHaveBeenCalled();
  });

  await runAssistantTask(command('chat'));

  expect(mocks.streamBrowserAnswer).toHaveBeenCalledOnce();
  expect(mocks.clearRunningTask).toHaveBeenCalledOnce();
});

describe('CLI agent task', () => {
  const runCli = (outcome: CliTaskOutcome) => {
    mocks.cliRunner = 'claude';
    mocks.runCliAgentTask.mockResolvedValue(outcome);
    return runAssistantTask(command('act'));
  };

  it('saves the final answer and shows it before the task ends', async () => {
    ownedBy({});

    await runCli({ ok: true, text: 'The build is green.' });

    expect(mocks.addMessage).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ content: 'The build is green.', kind: 'answer' }),
    );
    const posted = mocks.postToPanel.mock.calls.map(([message]) => message);
    expect(posted.map(message => message.state ?? message.type)).toEqual(['task.start', 'assistant_delta', 'task.ok']);
    expect(posted[1]).toMatchObject({ taskId: 'session-1', content: 'The build is green.', finished: true });
  });

  it('adds no empty answer when the CLI returns no text', async () => {
    ownedBy({});

    await runCli({ ok: true, text: '' });

    expect(mocks.addMessage).not.toHaveBeenCalled();
  });

  it('refuses a pause while the CLI agent runs', async () => {
    mocks.cliRunner = 'claude';
    let paused: boolean | undefined;
    mocks.runCliAgentTask.mockImplementation(async () => {
      paused = await pauseActiveTask();
      return { ok: true, text: '' };
    });

    await runAssistantTask(command('act'));

    expect(paused).toBe(false);
    expect(await pauseActiveTask()).toBe(true);
  });
});

describe('outcome of a task nobody is watching', () => {
  beforeEach(() => {
    mocks.loadAssistantModel.mockRejectedValue(new Error('401 Incorrect API key provided'));
  });

  const savedReason = expect.objectContaining({ actor: 'system', content: 'bg_errors_modelAuth' });

  it('saves why a scheduled run failed and reports it to the schedule and the notification', async () => {
    const onFinished = vi.fn();

    await runAssistantTask(command('chat'), undefined, { origin: 'schedule', onFinished });

    expect(mocks.addMessage).toHaveBeenCalledWith('session-1', savedReason);
    expect(onFinished).toHaveBeenCalledWith('task.fail', 'bg_errors_modelAuth');
    expect(mocks.notifyTaskAttention).toHaveBeenCalledWith('failed', 'bg_errors_modelAuth', 'schedule');
  });

  it('saves the reason when the panel that started the task is gone', async () => {
    ownedBy(null);

    await runAssistantTask(command('chat'));

    expect(mocks.addMessage).toHaveBeenCalledWith('session-1', savedReason);
  });

  it('leaves saving to the panel while the panel that started the task is open', async () => {
    ownedBy({});

    await runAssistantTask(command('chat'));

    expect(mocks.addMessage).not.toHaveBeenCalled();
  });

  it('saves nothing for an MCP task, which has no chat', async () => {
    await runAssistantTask(command('chat'), undefined, { origin: 'mcp' });

    expect(mocks.addMessage).not.toHaveBeenCalled();
  });

  it('tells that a chat request was interrupted when its panel closed', async () => {
    ownedBy(null);
    mocks.loadAssistantModel.mockResolvedValue({});
    mocks.streamBrowserAnswer.mockImplementation(async () => cancelActiveTask());

    await runAssistantTask(command('chat'));

    expect(mocks.addMessage).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ content: 'bg_task_interrupted' }),
    );
  });
});
