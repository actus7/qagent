import { createServer, connect, type AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QAgentMcpBridge } from './bridge';

const TOKEN = 'x'.repeat(32);

function listenOnFreePort(): Promise<{ port: number; close: () => Promise<void> }> {
  const blocker = createServer();
  return new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', () => {
      const { port } = blocker.address() as AddressInfo;
      resolve({ port, close: () => new Promise<void>(done => blocker.close(() => done())) });
    });
  });
}

function canConnect(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.end();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

describe('QAgentMcpBridge start', () => {
  it('listens after an earlier start failed on a busy port', async () => {
    const blocker = await listenOnFreePort();
    const bridge = new QAgentMcpBridge({ token: TOKEN, port: blocker.port });
    await assert.rejects(bridge.start());
    await blocker.close();

    try {
      await bridge.start();
      assert.equal(await canConnect(blocker.port), true);
    } finally {
      await bridge.stop();
    }
  });
});

describe('QAgentMcpBridge request timeout', () => {
  it('cancels a run_task the extension did not finish in time, so the extension is not left busy', async () => {
    const sent: { method: string }[] = [];
    const bridge = new QAgentMcpBridge({ token: TOKEN, port: 0, taskTimeoutMs: 20, requestTimeoutMs: 20 });
    // A connected extension socket that never answers.
    (bridge as unknown as { socket: unknown }).socket = {
      readyState: 1,
      send: (raw: string) => sent.push(JSON.parse(raw)),
    };

    await assert.rejects(bridge.request('run_task', { task: 'x' }), /TIMEOUT/);

    assert.deepEqual(
      sent.map(frame => frame.method),
      ['run_task', 'cancel_task'],
    );
    // The cancel request's own timer settles before the test ends.
    await new Promise(resolve => setTimeout(resolve, 40));
  });
});

describe('QAgentMcpBridge without the extension', () => {
  /** Attaches a fake extension socket that answers every request with its method name. */
  function attach(bridge: QAgentMcpBridge): void {
    const internals = bridge as unknown as {
      adoptSocket(socket: unknown): void;
      settle(frame: unknown): void;
    };
    internals.adoptSocket({
      readyState: 1,
      close: () => {},
      send: (raw: string) => {
        const { id, method } = JSON.parse(raw) as { id: string; method: string };
        setImmediate(() => internals.settle({ type: 'response', id, ok: true, result: method }));
      },
    });
  }

  it('holds an action for an extension that is about to reconnect', async () => {
    const bridge = new QAgentMcpBridge({ token: TOKEN, port: 0, extensionWaitMs: 1000 });
    const pending = ['run_action', 'run_task', 'list_tabs'].map(method =>
      bridge.request(method as 'run_action', { action: 'click' }),
    );
    setTimeout(() => attach(bridge), 30);

    assert.deepEqual(await Promise.all(pending), ['run_action', 'run_task', 'list_tabs']);
  });

  it('refuses list_actions and get_status at once, and an action after the wait', async () => {
    const bridge = new QAgentMcpBridge({ token: TOKEN, port: 0, extensionWaitMs: 100 });
    const startedAt = Date.now();
    await assert.rejects(bridge.request('list_actions', {}), { code: 'EXTENSION_NOT_CONNECTED' });
    await assert.rejects(bridge.request('get_status', {}), { code: 'EXTENSION_NOT_CONNECTED' });
    assert.ok(Date.now() - startedAt < 80);
    await assert.rejects(bridge.request('run_action', {}), { code: 'EXTENSION_NOT_CONNECTED' });
    assert.ok(Date.now() - startedAt >= 90);
  });

  it('warns that an action may have run when the extension goes away in the middle of it', async () => {
    const bridge = new QAgentMcpBridge({ token: TOKEN, port: 0 });
    (bridge as unknown as { adoptSocket(socket: unknown): void }).adoptSocket({
      readyState: 1,
      close: () => {},
      send: () => {},
    });
    const pending = bridge.request('run_action', { action: 'click' });
    const rejected = assert.rejects(pending, /^Error: EXTENSION_REPLACED: .*may already have run.*page_snapshot/);
    attach(bridge);
    await rejected;
  });

  it('changes the connection time only when an extension connects', async () => {
    const bridge = new QAgentMcpBridge({ token: TOKEN, port: 0 });
    assert.equal(bridge.extensionConnectedSince(), null);
    attach(bridge);
    const first = bridge.extensionConnectedSince();
    assert.equal(bridge.extensionConnectedSince(), first);
    await new Promise(resolve => setTimeout(resolve, 5));
    attach(bridge);
    assert.notEqual(bridge.extensionConnectedSince(), first);
  });
});
