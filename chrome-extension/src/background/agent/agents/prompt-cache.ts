import type { LanguageModel } from 'ai';
import type { ModelMessage } from '../messages/model-messages';

const EPHEMERAL = { anthropic: { cacheControl: { type: 'ephemeral' } } } as const;

/** Anthropic needs explicit cache breakpoints; OpenAI and Gemini cache stable prefixes on their own. */
export function supportsExplicitPromptCache(model: LanguageModel): boolean {
  return typeof model === 'object' && typeof model?.provider === 'string' && model.provider.startsWith('anthropic');
}

/**
 * Marks two cache breakpoints: the first system message (caches the tool schema and the system prompt, which
 * Anthropic orders before the messages) and the last message (the next call reuses the whole history prefix).
 * Messages are copied, never mutated.
 */
export function withPromptCacheBreakpoints(messages: ModelMessage[]): ModelMessage[] {
  const systemIndex = messages.findIndex(message => message.role === 'system');
  const lastIndex = messages.length - 1;
  return messages.map((message, index) =>
    index === systemIndex || index === lastIndex
      ? ({ ...message, providerOptions: { ...message.providerOptions, ...EPHEMERAL } } as ModelMessage)
      : message,
  );
}
