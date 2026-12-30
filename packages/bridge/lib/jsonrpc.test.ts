import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clientNameOf, handleJsonRpcPayload, type McpSession, type McpToolHost } from './jsonrpc';

describe('clientNameOf', () => {
  it('reads clientInfo.name from an initialize request', () => {
    const message = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'claude-code' } } };
    assert.equal(clientNameOf(message), 'claude-code');
  });

  it('ignores other methods, malformed names and missing info', () => {
    assert.equal(clientNameOf({ method: 'tools/call', params: { clientInfo: { name: 'codex' } } }), undefined);
    assert.equal(clientNameOf({ method: 'initialize', params: { clientInfo: { name: 42 } } }), undefined);
    assert.equal(clientNameOf({ method: 'initialize', params: {} }), undefined);
    assert.equal(clientNameOf('initialize'), undefined);
  });

  it('trims the name and cuts it to the extension limit', () => {
    const long = `  ${'x'.repeat(200)}  `;
    const name = clientNameOf({ method: 'initialize', params: { clientInfo: { name: long } } });
    assert.equal(name?.length, 128);
    assert.equal(clientNameOf({ method: 'initialize', params: { clientInfo: { name: '   ' } } }), undefined);
  });
});

describe('long tool calls', () => {
  /** A host whose only tool ends when the test says so, or when it is cancelled. */
  function slowHost() {
    let finish = () => {};
    let signal: AbortSignal | undefined;
    const host: McpToolHost = {
      listTools: () => [{ name: 'slow', description: '', inputSchema: {} }],
      callTool: (_name, _args, callSignal) => {
        signal = callSignal;
        return new Promise(resolve => {
          finish = () => resolve({ content: [{ type: 'text', text: 'done' }] });
        });
      },
    };
    return { host, finish: () => finish(), aborted: () => signal?.aborted };
  }

  function session() {
    const sent: { method: string; params?: Record<string, unknown> }[] = [];
    const value: McpSession = { calls: new Map(), notify: (method, params) => sent.push({ method, params }) };
    return { value, sent };
  }

  const server = { name: 'qagent', version: '0' };
  const flush = () => new Promise(resolve => setImmediate(resolve));

  it('aborts the call named by notifications/cancelled and sends no answer for it', async () => {
    const slow = slowHost();
    const { value } = session();
    const call = handleJsonRpcPayload(
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'slow' } },
      slow.host,
      server,
      value,
    );
    await flush();
    const cancel = (requestId: number) =>
      handleJsonRpcPayload(
        { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } },
        slow.host,
        server,
        value,
      );
    await cancel(8);
    assert.equal(slow.aborted(), false);
    await cancel(7);
    assert.equal(slow.aborted(), true);
    slow.finish();
    assert.equal(await call, null);
    assert.equal(value.calls.size, 0);
  });

  it('reports progress only for a call that carries a progress token, until it ends', async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const slow = slowHost();
    const { value, sent } = session();
    const call = (id: number, meta: Record<string, unknown>) =>
      handleJsonRpcPayload(
        { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'slow', ...meta } },
        slow.host,
        server,
        value,
      );

    const plain = call(1, {});
    await flush();
    t.mock.timers.tick(30_000);
    assert.equal(sent.length, 0);
    slow.finish();
    await plain;

    const tracked = call(2, { _meta: { progressToken: 'p1' } });
    await flush();
    t.mock.timers.tick(30_000);
    assert.ok(sent.length >= 2);
    assert.ok(sent.every(item => item.method === 'notifications/progress' && item.params?.progressToken === 'p1'));
    const values = sent.map(item => Number(item.params?.progress));
    assert.ok(values.every((item, index) => index === 0 || item > values[index - 1]));
    slow.finish();
    await tracked;
    const count = sent.length;
    t.mock.timers.tick(30_000);
    assert.equal(sent.length, count);
  });
});
