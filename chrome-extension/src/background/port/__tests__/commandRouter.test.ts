import { beforeEach, describe, expect, it, vi } from 'vitest';
import { routeSidePanelCommand } from '../commandRouter';
import { runtimeStore } from '../../state/runtimeStore';

const pauseActiveTask = vi.hoisted(() => vi.fn());

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));
vi.mock('@extension/storage', () => ({}));
vi.mock('../../agent/types', () => ({ DEFAULT_AGENT_OPTIONS: {} }));
vi.mock('../../services/assistant-model', () => ({}));
vi.mock('../../services/conversation-compaction', () => ({}));
vi.mock('../../services/speechToText', () => ({}));
vi.mock('../../services/workflowRecording', () => ({}));
vi.mock('../../services/tabCapture', () => ({}));
vi.mock('../../workflows/build', () => ({}));
vi.mock('../../state/browserSession', () => ({}));
vi.mock('../../task/agentBrowserControl', () => ({}));
vi.mock('../../task/taskRunner', () => ({ pauseActiveTask }));

describe('pause_task', () => {
  beforeEach(() => {
    runtimeStore.setState({ panelTask: { taskId: 't1', port: {} as chrome.runtime.Port } });
  });

  it('puts the panel back to running and says why when the task cannot be paused', async () => {
    pauseActiveTask.mockResolvedValue(false);
    const post = vi.fn();

    await routeSidePanelCommand({ type: 'pause_task' }, post);

    expect(post.mock.calls.map(([message]) => message)).toEqual([
      expect.objectContaining({
        type: 'execution',
        state: 'task.resume',
        data: expect.objectContaining({ taskId: 't1' }),
      }),
      { type: 'error', error: 'bg_task_pauseUnsupported' },
    ]);
  });

  it('confirms a pause that was applied', async () => {
    pauseActiveTask.mockResolvedValue(true);
    const post = vi.fn();

    await routeSidePanelCommand({ type: 'pause_task' }, post);

    expect(post.mock.calls).toEqual([[{ type: 'success' }]]);
  });
});
