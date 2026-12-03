import { describe, expect, it } from 'vitest';
import { MessageHistory, MessageMetadata } from '../views';
import type { ModelMessage } from '../model-messages';

const msg = (role: 'system' | 'user' | 'assistant' | 'tool', content: string) =>
  ({ role, content }) as unknown as ModelMessage;

describe('MessageHistory.removeLastStateMessage', () => {
  it('removes the state message even when a plan was appended after it', () => {
    const history = new MessageHistory();
    history.addMessage(msg('system', 'sys'), new MessageMetadata(10, 'init'));
    history.addMessage(msg('user', 'task'), new MessageMetadata(10, 'init'));
    history.addMessage(msg('user', 'state'), new MessageMetadata(5));
    history.addMessage(msg('assistant', '<plan>step</plan>'), new MessageMetadata(4));

    history.removeLastStateMessage();

    expect(history.messages.map(m => m.message.content)).toEqual(['sys', 'task', '<plan>step</plan>']);
    expect(history.totalTokens).toBe(24);
  });

  it('removes the last state message and keeps earlier ones', () => {
    const history = new MessageHistory();
    history.addMessage(msg('system', 'sys'), new MessageMetadata(10, 'init'));
    history.addMessage(msg('user', 'task'), new MessageMetadata(10, 'init'));
    history.addMessage(msg('user', 'old state'), new MessageMetadata(5));
    history.addMessage(msg('assistant', 'answer'), new MessageMetadata(4));
    history.addMessage(msg('user', 'state'), new MessageMetadata(3));

    history.removeLastStateMessage();

    expect(history.messages.map(m => m.message.content)).toEqual(['sys', 'task', 'old state', 'answer']);
  });

  it('does nothing when only init messages remain', () => {
    const history = new MessageHistory();
    history.addMessage(msg('system', 'sys'), new MessageMetadata(10, 'init'));
    history.addMessage(msg('user', 'task'), new MessageMetadata(10, 'init'));

    history.removeLastStateMessage();

    expect(history.messages).toHaveLength(2);
  });
});
