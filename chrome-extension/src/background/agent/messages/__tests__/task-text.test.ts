import { describe, expect, it } from 'vitest';
import { messageText, userMessage } from '../model-messages';
import MessageManager from '../service';

const TASK =
  'type ada@example.com into the email box, then log in with password: Hunter2pass and card 4111 1111 1111 1111';
const FILE = '<nano_attached_files>password: hunter2pass</nano_attached_files>';

describe("the user's own task", () => {
  const manager = new MessageManager();
  const textWith = (needle: string) =>
    manager
      .getMessages()
      .map(messageText)
      .find(text => text.includes(needle)) ?? '';

  it('reaches the model as written, first task and follow-up, while attachments stay filtered', () => {
    manager.initTaskMessages({ role: 'system', content: 'system' }, `${TASK}\n${FILE}`);
    expect(textWith('Your ultimate task is')).toContain(TASK);
    expect(textWith('Your ultimate task is')).toContain('[REDACTED_CREDENTIAL]');

    manager.addStateMessage(userMessage('state'));
    manager.addNewTask(TASK);
    expect(textWith('Your new ultimate task is')).toContain(TASK);
  });
});
