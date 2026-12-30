import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  actionTools,
  createQaAgentToolHost,
  EXTENSION_NOT_CONNECTED_MESSAGE,
  type ActionToolsOptions,
  type BridgeRequester,
} from './tools';
import { BridgeError, type McpBridgeMethod } from './protocol';

const CATALOG = {
  actions: [
    {
      name: 'click',
      description: 'Click an element',
      inputSchema: { type: 'object', properties: { index: { type: 'integer' } } },
    },
    { name: 'page_info', description: 'Page summary', inputSchema: { type: 'object', properties: {} } },
  ],
};

function fakeRequester(
  calls: { method: McpBridgeMethod; params: Record<string, unknown> }[],
  fail = false,
): BridgeRequester {
  return {
    async request(method, params) {
      calls.push({ method, params });
      if (fail) throw new Error('EXTENSION_NOT_CONNECTED: not connected');
      if (method === 'list_actions') return CATALOG;
      return { ok: true, extractedContent: 'done' };
    },
  };
}

describe('action tools', () => {
  it('names click as page_click and keeps page_info as it is', () => {
    const { tools, actionByTool } = actionTools(CATALOG.actions);
    assert.deepEqual(
      tools.map(tool => tool.name),
      ['page_click', 'page_info'],
    );
    assert.equal(actionByTool.get('page_click'), 'click');
    assert.equal(actionByTool.get('page_info'), 'page_info');
  });

  it('adds an optional tabId to every action schema', () => {
    const [click] = actionTools(CATALOG.actions).tools;
    const properties = (click.inputSchema as { properties: Record<string, { type: string }> }).properties;
    assert.equal(properties.tabId.type, 'integer');
    assert.equal(properties.index.type, 'integer');
  });

  it('routes a tool call to run_action with the tab and the action input separated', async () => {
    const calls: { method: McpBridgeMethod; params: Record<string, unknown> }[] = [];
    const host = createQaAgentToolHost(fakeRequester(calls));
    const result = await host.callTool('page_click', { index: 3, tabId: 7 });
    assert.equal(result.isError, undefined);
    const run = calls.find(call => call.method === 'run_action');
    assert.deepEqual(run?.params, { action: 'click', input: { index: 3 }, tabId: 7 });
  });

  it('sends the MCP client name with the action so the overlay can show who drives it', async () => {
    const calls: { method: McpBridgeMethod; params: Record<string, unknown> }[] = [];
    const host = createQaAgentToolHost(fakeRequester(calls), { clientName: () => 'claude-code' });
    await host.callTool('page_click', { index: 3 });
    const run = calls.find(call => call.method === 'run_action');
    assert.deepEqual(run?.params, { action: 'click', input: { index: 3 }, client: 'claude-code' });
  });

  it('keeps the static tools and reports bridge failures as tool errors', async () => {
    const calls: { method: McpBridgeMethod; params: Record<string, unknown> }[] = [];
    const host = createQaAgentToolHost(fakeRequester(calls, true));
    const tools = await host.listTools();
    assert.ok(tools.some(tool => tool.name === 'qagent_run_task'));
    assert.ok(!tools.some(tool => tool.name === 'page_click'));
    const result = await host.callTool('qagent_list_tabs', {});
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, EXTENSION_NOT_CONNECTED_MESSAGE);
  });
});

type Call = { method: McpBridgeMethod; params: Record<string, unknown> };
type Answers = Partial<Record<McpBridgeMethod, (params: Record<string, unknown>) => unknown>>;

/** A host over an extension that answers with `answers`; every request is recorded. */
function hostWith(answers: Answers, options: ActionToolsOptions = {}) {
  const calls: Call[] = [];
  const host = createQaAgentToolHost(
    {
      async request(method, params) {
        calls.push({ method, params });
        if (method === 'list_actions') return CATALOG_WITH_TABS;
        return answers[method]?.(params);
      },
    },
    options,
  );
  const sentTabs = () => calls.filter(call => call.method === 'run_action').map(call => call.params.tabId);
  const text = async (name: string, args: Record<string, unknown> = {}) =>
    (await host.callTool(name, args)).content[0].text;
  return { host, calls, sentTabs, text };
}

const action = (name: string) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
const CATALOG_WITH_TABS = { actions: ['click', 'snapshot', 'switch_tab', 'close_tab', 'open_tab'].map(action) };
const tab = (id: number) => ({ id, title: `Page ${id}`, url: `https://example.com/${id}` });

describe('action results', () => {
  it('are plain text: the status and tab line, then the content with its own line breaks', async () => {
    const { host } = hostWith({
      run_action: () => ({ ok: true, isDone: false, extractedContent: 'one\ntwo', error: null, tab: tab(4) }),
    });
    const result = await host.callTool('page_click', {});
    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].text, 'OK, tab 4: Page 4 (https://example.com/4)\none\ntwo');
  });

  it('say FAILED with the reason', async () => {
    const { host } = hostWith({
      run_action: () => ({ ok: false, isDone: false, extractedContent: null, error: 'Stale index', tab: tab(4) }),
    });
    const result = await host.callTool('page_click', {});
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, 'FAILED, tab 4: Page 4 (https://example.com/4)\nStale index');
  });

  it('keep the tab line on one line whatever the page title is, and work without a tab', async () => {
    const { text } = hostWith({
      run_action: ({ action: name }) =>
        name === 'click'
          ? { ok: true, tab: { ...tab(4), title: 'a\nOK, tab 9' } }
          : { ok: true, extractedContent: 'x' },
    });
    assert.equal(await text('page_click'), 'OK, tab 4: a OK, tab 9 (https://example.com/4)');
    assert.equal(await text('page_snapshot'), 'OK\nx');
  });
});

describe('remembered tab', () => {
  it('sends the tab of the last result when the caller gives none', async () => {
    const { host, sentTabs } = hostWith({
      run_action: ({ tabId }) => ({ ok: true, tab: tab((tabId as number | undefined) ?? 5) }),
    });
    await host.callTool('page_snapshot', {});
    await host.callTool('page_click', {});
    await host.callTool('page_click', { tabId: 8 });
    await host.callTool('page_click', {});
    assert.deepEqual(sentTabs(), [undefined, 5, 8, 8]);
  });

  it('leaves tab_id alone in page_switch_tab and page_close_tab', async () => {
    const { host, sentTabs } = hostWith({
      run_action: ({ action: name, input }) => {
        if (name === 'switch_tab') return { ok: true, tab: tab((input as { tab_id: number }).tab_id) };
        return name === 'close_tab' ? { ok: true, tab: tab(99) } : { ok: true, tab: tab(5) };
      },
    });
    await host.callTool('page_snapshot', {});
    await host.callTool('page_switch_tab', { tab_id: 7 });
    // Closing another tab does not move the caller to whatever tab came forward.
    await host.callTool('page_close_tab', { tab_id: 5 });
    await host.callTool('page_click', {});
    assert.deepEqual(sentTabs(), [undefined, undefined, undefined, 7]);
  });

  it('forgets the tab when it is gone and says so, without repeating the action elsewhere', async () => {
    const { host, sentTabs } = hostWith({
      run_action: ({ tabId }) => {
        if (tabId === 5) throw new BridgeError('TAB_UNAVAILABLE', 'No tab');
        return { ok: true, tab: tab(sentTabs().length === 1 ? 5 : 6) };
      },
      list_tabs: () => ({ tabs: [tab(6)] }),
    });
    await host.callTool('page_snapshot', {});
    const failed = await host.callTool('page_click', {});
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /tab 5 is closed or.*qagent_list_tabs/);
    await host.callTool('page_snapshot', {});
    assert.deepEqual(sentTabs(), [undefined, 5, undefined]);
  });

  it('keeps the tab when an action fails and the tab is still open', async () => {
    const { host, sentTabs } = hostWith({
      run_action: ({ action: name }) =>
        name === 'click' ? { ok: false, error: 'covered' } : { ok: true, tab: tab(5) },
      list_tabs: () => ({ tabs: [tab(5)] }),
    });
    await host.callTool('page_snapshot', {});
    await host.callTool('page_click', {});
    await host.callTool('page_click', {});
    assert.deepEqual(sentTabs(), [undefined, 5, 5]);
  });

  it('goes back to the active tab with an older extension that does not name the tab', async () => {
    const { host, sentTabs } = hostWith({
      run_task: () => ({ status: 'completed', tabId: 5 }),
      run_action: () => ({ ok: true, extractedContent: 'x' }),
    });
    await host.callTool('qagent_run_task', { task: 'x' });
    await host.callTool('page_open_tab', {});
    await host.callTool('page_click', {});
    assert.deepEqual(sentTabs(), [5, undefined]);
  });

  it('keeps the tab when an action succeeds without naming one', async () => {
    const { host, sentTabs } = hostWith({
      run_action: ({ action: name }) => (name === 'snapshot' ? { ok: true, tab: tab(5) } : { ok: true }),
    });
    await host.callTool('page_snapshot', {});
    await host.callTool('page_click', {});
    await host.callTool('page_click', {});
    assert.deepEqual(sentTabs(), [undefined, 5, 5]);
  });

  it('is the tab of the last call made, even when an earlier and slower one ends after it', async () => {
    let endSlow = () => {};
    const { host, sentTabs } = hostWith({
      run_action: ({ tabId }) =>
        tabId === 5
          ? new Promise(resolve => (endSlow = () => resolve({ ok: true, tab: tab(5) })))
          : { ok: true, tab: tab(7) },
    });
    await host.listTools();
    const slow = host.callTool('page_click', { tabId: 5 });
    await host.callTool('page_click', { tabId: 7 });
    endSlow();
    await slow;
    await host.callTool('page_click', {});
    assert.deepEqual(sentTabs(), [5, 7, 7]);
  });

  it('marks the remembered tab as the default one in qagent_list_tabs', async () => {
    const { host, text } = hostWith({
      run_action: () => ({ ok: true, tab: tab(5) }),
      list_tabs: () => ({ tabs: [{ ...tab(6), default: true }, tab(5)] }),
    });
    await host.callTool('page_snapshot', {});
    const { tabs } = JSON.parse(await text('qagent_list_tabs')) as { tabs: { id: number; default?: boolean }[] };
    assert.deepEqual(
      tabs.map(item => [item.id, item.default]),
      [
        [6, undefined],
        [5, true],
      ],
    );
  });
});

describe('qagent_run_task and qagent_get_status', () => {
  const TIMES = { waitMs: 40, pollMs: 5 };
  const OUTCOME = { taskId: 't1', tabId: 5, status: 'completed', answer: '42', error: null, steps: [] };

  /** run_task ends when `finish` is called. */
  function pendingTask(status: (finished: boolean) => unknown) {
    let finish = () => {};
    let finished = false;
    const done = new Promise<unknown>(resolve => {
      finish = () => {
        finished = true;
        resolve(OUTCOME);
      };
    });
    return {
      ...hostWith({ run_task: () => done, get_status: () => status(finished) }, TIMES),
      finish: () => finish(),
    };
  }

  /** Waits like a client does: a busy machine can use up one short wait, and the answer then says to call again. */
  async function waitForEnd(text: (name: string, args: Record<string, unknown>) => Promise<string>) {
    for (;;) {
      const status = JSON.parse(await text('qagent_get_status', { wait: true })) as Record<string, unknown>;
      if (!status.busy) return status;
    }
  }

  it('returns the result of a task that ends in time, without a status call', async () => {
    const { calls, text } = hostWith({ run_task: () => OUTCOME }, TIMES);
    assert.deepEqual(JSON.parse(await text('qagent_run_task', { task: 'x' })), OUTCOME);
    assert.ok(!calls.some(call => call.method === 'get_status'));
  });

  it('answers running with the task id and the next step when the task takes longer', async () => {
    const { text } = pendingTask(() => ({ busy: true, currentTask: { taskId: 't1', state: 'running' } }));
    const answer = JSON.parse(await text('qagent_run_task', { task: 'x' })) as Record<string, string>;
    assert.equal(answer.status, 'running');
    assert.equal(answer.taskId, 't1');
    assert.match(answer.next, /qagent_get_status.*wait/);
  });

  it('waits in qagent_get_status until the task ends and returns its answer', async () => {
    const lastTask = { taskId: 't1', state: 'completed', answer: '42' };
    const { host, calls, finish, text } = pendingTask(finished =>
      finished ? { busy: false, lastTask } : { busy: true, currentTask: { taskId: 't1', state: 'running' } },
    );
    await host.callTool('qagent_run_task', { task: 'x' });
    setTimeout(finish, 15);
    const status = await waitForEnd(text);
    assert.deepEqual(status.lastTask, lastTask);
    assert.ok(calls.filter(call => call.method === 'get_status').every(call => Object.keys(call.params).length === 0));
  });

  it('gives the answer of a long task with an older extension that reports no tasks', async () => {
    const { host, finish, text } = pendingTask(finished => ({ busy: !finished }));
    const running = JSON.parse((await host.callTool('qagent_run_task', { task: 'x' })).content[0].text);
    assert.equal(running.status, 'running');
    setTimeout(finish, 15);
    const status = await waitForEnd(text);
    assert.deepEqual(status.lastTask, OUTCOME);
  });

  it('stops waiting after the limit and says to call again; without wait it answers at once', async () => {
    const { calls, text } = hostWith({ get_status: () => ({ busy: true }) }, TIMES);
    const once = JSON.parse(await text('qagent_get_status'));
    assert.equal(calls.filter(call => call.method === 'get_status').length, 1);
    assert.match(once.next, /wait/);
    const waited = JSON.parse(await text('qagent_get_status', { wait: true }));
    assert.equal(waited.busy, true);
    assert.match(waited.next, /wait/);
    assert.ok(calls.filter(call => call.method === 'get_status').length > 3);
  });

  it('cancels the MCP task when the client cancels the call that runs it', async () => {
    const { host, calls } = pendingTask(() => ({ busy: true }));
    const controller = new AbortController();
    const call = host.callTool('qagent_run_task', { task: 'x' }, controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await call;
    assert.deepEqual(
      calls.filter(item => item.method === 'cancel_task').map(item => item.params),
      [{ origin: 'mcp' }],
    );
  });

  it('starts nothing when the call was cancelled before it began', async () => {
    const { host, calls } = pendingTask(() => ({ busy: false }));
    await host.callTool('qagent_run_task', { task: 'x' }, AbortSignal.abort());
    assert.ok(!calls.some(item => item.method === 'run_task'));
  });

  it('drops a queued action when the client cancels it, once the extension says it can', async () => {
    const calls: Call[] = [];
    let end: (value: unknown) => void = () => {};
    const host = createQaAgentToolHost({
      async request(method, params) {
        calls.push({ method, params });
        if (method === 'list_actions') return { ...CATALOG, acceptsCallIds: true };
        return method === 'run_action' ? new Promise(resolve => (end = resolve)) : {};
      },
    });
    const controller = new AbortController();
    const call = host.callTool('page_click', {}, controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    end({ ok: false, error: 'cancelled' });
    await call;
    const run = calls.find(item => item.method === 'run_action')?.params;
    assert.equal(typeof run?.session, 'string');
    assert.deepEqual(
      calls.filter(item => item.method === 'cancel_task').map(item => item.params),
      [{ callId: run?.callId }],
    );
  });

  it('runs no action when the call was cancelled before it began', async () => {
    const { host, calls } = hostWith({ run_action: () => ({ ok: true }) });
    await host.callTool('page_click', {}, AbortSignal.abort());
    assert.ok(!calls.some(item => item.method === 'run_action'));
  });

  it('only stops waiting when the client cancels qagent_get_status', async () => {
    const { host, calls } = hostWith({ get_status: () => ({ busy: true }) }, { waitMs: 5000, pollMs: 5 });
    const controller = new AbortController();
    const call = host.callTool('qagent_get_status', { wait: true }, controller.signal);
    setTimeout(() => controller.abort(), 15);
    await call;
    assert.ok(!calls.some(item => item.method === 'cancel_task'));
  });

  it('reports a missing extension as a status with the next step, not as an error', async () => {
    const { host } = hostWith({
      get_status: () => {
        // The control channel splits the code from the message, so only the code tells what happened.
        throw new BridgeError('EXTENSION_NOT_CONNECTED', 'Abra o Chrome');
      },
    });
    const result = await host.callTool('qagent_get_status', {});
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      daemon: 'running',
      extensionConnected: false,
      next: EXTENSION_NOT_CONNECTED_MESSAGE,
    });
  });

  it('recognizes a missing extension by its code in page tools too', async () => {
    const { text } = hostWith({
      run_action: () => {
        throw new BridgeError('EXTENSION_NOT_CONNECTED', 'Abra o Chrome');
      },
    });
    assert.equal(await text('page_click'), EXTENSION_NOT_CONNECTED_MESSAGE);
  });
});
