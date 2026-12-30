import { describe, expect, it, vi } from 'vitest';

vi.mock('webextension-polyfill', () => ({ default: {} }));
vi.mock('../../state/browserSession', () => ({
  browserContext: { getEngineName: () => 'chrome-debugger' },
}));
vi.mock('../../task/taskRunner', () => ({ isAssistantTaskRunning: () => false }));

const { listBridgeActions } = await import('../mcpBridge/actionRunner');

describe('list_actions catalog', () => {
  const { actions } = listBridgeActions();
  const names = actions.map(action => action.name);

  it('exposes browser actions with a JSON schema for each input', () => {
    expect(names).toContain('click');
    expect(names).toContain('page_info');
    for (const action of actions) {
      expect(action.description.length).toBeGreaterThan(0);
      expect(action.inputSchema.type).toBe('object');
    }
  });

  it('offers one name per action, and keeps the two scrolls that nothing else replaces', () => {
    for (const synonym of [
      'go_to_url',
      'go_back',
      'click_element',
      'input_text',
      'send_keys',
      'get_url',
      'next_page',
    ]) {
      expect(names).not.toContain(synonym);
    }
    expect(names).toEqual(expect.arrayContaining(['open', 'back', 'scroll_to_percent', 'scroll_to_text']));
  });

  it('does not repeat the tool name and the purpose of intent in every schema', () => {
    const click = actions.find(action => action.name === 'click')?.inputSchema;
    expect(click).not.toHaveProperty('title');
    expect(click?.properties).toMatchObject({ intent: { type: 'string' }, selector: { type: 'string' } });
    expect(JSON.stringify(actions)).not.toContain('purpose of this action');
  });

  it('leaves out task control and host tools', () => {
    for (const hidden of ['done', 'ask_user', 'todo_write', 'shell_exec', 'fs_write']) {
      expect(names).not.toContain(hidden);
    }
  });
});
