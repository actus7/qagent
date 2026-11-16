import { describe, expect, it } from 'vitest';
import type { LanguageModel } from 'ai';
import { supportsExplicitPromptCache, withPromptCacheBreakpoints } from '../agents/prompt-cache';
import type { ModelMessage } from '../messages/model-messages';

const CACHE = { anthropic: { cacheControl: { type: 'ephemeral' } } };

describe('prompt cache breakpoints', () => {
  it('marks the system message and the last message only, without mutating the input', () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'task' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'state' },
    ];
    const marked = withPromptCacheBreakpoints(messages);
    expect(marked.map(message => message.providerOptions ?? null)).toEqual([CACHE, null, null, CACHE]);
    expect(messages[0].providerOptions).toBeUndefined();
  });

  it('keeps provider options already on a message', () => {
    const marked = withPromptCacheBreakpoints([{ role: 'user', content: 'x', providerOptions: { openai: { a: 1 } } }]);
    expect(marked[0].providerOptions).toEqual({ openai: { a: 1 }, ...CACHE });
  });

  it('applies to Anthropic models only', () => {
    expect(supportsExplicitPromptCache({ provider: 'anthropic.messages' } as LanguageModel)).toBe(true);
    expect(supportsExplicitPromptCache({ provider: 'openai.chat' } as LanguageModel)).toBe(false);
    expect(supportsExplicitPromptCache({} as LanguageModel)).toBe(false);
    expect(supportsExplicitPromptCache('anthropic/claude' as LanguageModel)).toBe(false);
  });
});
