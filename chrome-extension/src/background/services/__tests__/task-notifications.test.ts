import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generalSettingsStore } from '@extension/storage';
import { ExecutionState } from '../../agent/event/types';
import { runtimeStore } from '../../state/runtimeStore';
import { attentionEventForState, notifyTaskAttention, shouldNotify } from '../task-notifications';

describe('shouldNotify', () => {
  it('notifies for a finished task when the setting is on and no panel is connected', () => {
    expect(shouldNotify({ enabled: true, panelConnected: false, event: 'completed' })).toBe(true);
  });

  it('stays silent when the setting is off', () => {
    expect(shouldNotify({ enabled: false, panelConnected: false, event: 'failed' })).toBe(false);
  });

  it('stays silent while the side panel is connected to show the result', () => {
    expect(shouldNotify({ enabled: true, panelConnected: true, event: 'completed' })).toBe(false);
  });

  it('stays silent when there is no event that needs the user', () => {
    expect(shouldNotify({ enabled: true, panelConnected: false, event: null })).toBe(false);
  });
});

describe('attentionEventForState', () => {
  it('maps success and failure, and ignores cancels and pauses the user asked for', () => {
    expect(attentionEventForState(ExecutionState.TASK_OK)).toBe('completed');
    expect(attentionEventForState(ExecutionState.TASK_FAIL)).toBe('failed');
    expect(attentionEventForState(ExecutionState.TASK_CANCEL)).toBeNull();
    expect(attentionEventForState(ExecutionState.TASK_PAUSE)).toBeNull();
  });
});

describe('notifyTaskAttention with a side panel open', () => {
  const create = vi.fn();

  beforeEach(() => {
    create.mockClear();
    vi.stubGlobal('chrome', { ...globalThis.chrome, notifications: { create }, runtime: { getURL: () => 'icon' } });
    vi.spyOn(generalSettingsStore, 'getSettings').mockResolvedValue({ notifyOnCompletion: true } as never);
    runtimeStore.getState().reset();
    runtimeStore.getState().addPanelPort({} as chrome.runtime.Port);
  });

  it('notifies about a scheduled task, which no panel shows', async () => {
    await notifyTaskAttention('failed', 'The provider refused the API key.', 'schedule');

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ message: 'The provider refused the API key.' }),
    );
  });

  it.each(['panel', 'mcp', undefined] as const)('stays silent for origin %s', async origin => {
    await notifyTaskAttention('failed', 'Reason', origin);

    expect(create).not.toHaveBeenCalled();
  });
});
