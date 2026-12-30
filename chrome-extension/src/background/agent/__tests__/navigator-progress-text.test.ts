import { describe, expect, it, vi } from 'vitest';
import { t } from '@extension/i18n';
import { NavigatorActionRegistry, NavigatorAgent } from '../agents/navigator';
import type { AgentContext } from '../types';
import { ExecutionState } from '../event/types';
import { BasePrompt } from '../prompts/base';
import { systemMessage, userMessage } from '../messages/model-messages';
import { fakeChatModel } from '../../__tests__/utils/fakeChatModel';

vi.mock('../../browser/views', () => ({ BrowserStateHistory: class {} }));

class TestPrompt extends BasePrompt {
  getSystemMessage() {
    return systemMessage('system');
  }
  async getUserMessage() {
    return userMessage('user');
  }
}

function createNavigator(paused: boolean) {
  const emitEvent = vi.fn(async () => {});
  const context = {
    controller: new AbortController(),
    taskId: 't1',
    nSteps: 0,
    paused,
    stopped: false,
    stateMessageAdded: true,
    options: { useVision: false },
    history: { history: [] },
    messageManager: { cutMessages: vi.fn(), getMessages: () => [], removeLastStateMessage: vi.fn() },
    browserContext: { getCachedState: async () => ({ url: '', title: '', tabs: [] }) },
    emitEvent,
  } as unknown as AgentContext;
  const agent = new NavigatorAgent(new NavigatorActionRegistry([]), {
    context,
    prompt: new TestPrompt(),
    chatLLM: fakeChatModel('test'),
  });
  const detailsOf = (state: ExecutionState) =>
    (emitEvent.mock.calls as unknown as [string, ExecutionState, string][]).find(call => call[1] === state)?.[2];
  return { agent, detailsOf };
}

describe('navigator progress texts', () => {
  it('says in the user language what is happening and that a paused step was interrupted', async () => {
    const { agent, detailsOf } = createNavigator(true);

    await agent.execute();

    expect(detailsOf(ExecutionState.STEP_START)).toBe(t('exec_step_start'));
    expect(detailsOf(ExecutionState.STEP_CANCEL)).toBe(t('exec_step_cancel'));
  });

  it('explains a provider outage instead of showing the raw model error', async () => {
    const { agent, detailsOf } = createNavigator(false);
    const outage = Object.assign(new Error('The server had an error'), { statusCode: 500 });
    vi.spyOn(agent, 'invoke').mockRejectedValue(new Error('Failed to invoke gpt-4o', { cause: outage }));

    const output = await agent.execute();

    expect(output.error).toBe(t('bg_errors_modelServer'));
    expect(detailsOf(ExecutionState.STEP_FAIL)).toBe(t('exec_step_fail', [t('bg_errors_modelServer')]));
  });
});
