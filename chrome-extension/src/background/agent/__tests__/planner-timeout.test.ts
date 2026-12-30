import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as AiModule from 'ai';
import { generateText } from 'ai';
import { PlannerAgent } from '../agents/planner';
import { LLMTimeoutError } from '../agents/errors';
import type { AgentContext } from '../types';
import { systemMessage, userMessage } from '../messages/model-messages';
import { fakeChatModel } from '../../__tests__/utils/fakeChatModel';

vi.mock('@extension/i18n', () => ({ t: (key: string, args: string[] = []) => [key, ...args].join(' ') }));
vi.mock('ai', async importOriginal => ({ ...(await importOriginal<typeof AiModule>()), generateText: vi.fn() }));

function createPlanner() {
  const emitEvent = vi.fn().mockResolvedValue(undefined);
  const context = {
    controller: new AbortController(),
    emitEvent,
    messageManager: { getMessages: () => [userMessage('task'), userMessage('state')] },
    options: { useVision: false },
  } as unknown as AgentContext;
  const prompt = {
    getSystemMessage: () => systemMessage('planner system'),
    getUserMessage: async () => userMessage('state'),
  };
  const planner = new PlannerAgent({
    chatLLM: fakeChatModel('planner-model'),
    context,
    prompt: prompt as never,
  });
  return { planner, emitEvent };
}

describe('PlannerAgent', () => {
  afterEach(() => vi.mocked(generateText).mockReset());

  it('hands the final answer over as the model wrote it', async () => {
    const answer = 'The account is ada@example.com, password: hunter2pass.';
    const { planner, emitEvent } = createPlanner();
    vi.spyOn(planner, 'invoke').mockResolvedValue({
      observation: 'saw password: hunter2pass',
      challenges: '',
      done: true,
      next_steps: '',
      final_answer: answer,
      reasoning: '',
      web_task: true,
    });

    const output = await planner.execute();

    expect(output.result?.final_answer).toBe(answer);
    expect(output.result?.observation).toBe('saw [REDACTED_CREDENTIAL]');
    expect(emitEvent).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), answer);
  });

  it('explains a provider failure instead of showing its raw text', async () => {
    const { planner, emitEvent } = createPlanner();
    vi.spyOn(planner, 'invoke').mockRejectedValue(Object.assign(new Error('upstream boom'), { statusCode: 500 }));

    const output = await planner.execute();

    expect(emitEvent).toHaveBeenNthCalledWith(1, expect.anything(), expect.anything(), 'exec_plan_start');
    expect(output.error).toBe('bg_errors_modelServer');
    expect(emitEvent).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'exec_step_fail bg_errors_modelServer',
    );
  });

  it('returns the timeout as a step error instead of cancelling the planner', async () => {
    vi.mocked(generateText).mockRejectedValue(new LLMTimeoutError('[planner-model] structured output timed out'));
    const { planner, emitEvent } = createPlanner();

    const output = await planner.execute();

    expect(output.error).toContain('timed out');
    expect(output.result).toBeUndefined();
    expect(emitEvent).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.stringContaining('timed out'),
    );
  });
});
