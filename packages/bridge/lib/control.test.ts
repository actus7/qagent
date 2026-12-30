import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ControlClient, ControlServer, type ControlTarget } from './control';
import { DaemonRequester } from './mcp-server';
import type { BridgeError } from './protocol';

const TOKEN = 't'.repeat(32);
const SHORT_TIMEOUT_MS = 60;
const SLOW_ANSWER_MS = 200;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const hasCode = (code: string) => (error: BridgeError) => error.code === code;

describe('ControlClient', () => {
  const cleanups: (() => Promise<unknown> | unknown)[] = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  async function controlServer(target: Partial<ControlTarget>): Promise<number> {
    const server = new ControlServer({
      port: 0,
      token: TOKEN,
      target: {
        request: async () => null,
        host: async () => null,
        extensionConnectedSince: () => null,
        ...target,
      },
      describe: () => ({}),
      onShutdown: () => {},
    });
    await server.start();
    cleanups.push(() => server.stop());
    return server.getPort();
  }

  /** A server that reads one request and drops the socket without answering, like a daemon killed mid-call. */
  async function droppingServer(): Promise<{ port: number; delivered: () => number }> {
    let delivered = 0;
    const server: Server = createServer((socket: Socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => {
        delivered += 1;
        socket.destroy();
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise(resolve => server.close(resolve)));
    return { port: (server.address() as AddressInfo).port, delivered: () => delivered };
  }

  it('waits for run_task, run_action and host tools past the timeout of the short requests', async () => {
    const slow = async () => {
      await sleep(SLOW_ANSWER_MS);
      return 'done';
    };
    const port = await controlServer({ request: slow, host: slow });
    const client = new ControlClient(port, TOKEN, undefined, SHORT_TIMEOUT_MS);

    assert.equal(await client.request('run_task', {}), 'done');
    assert.equal(await client.request('run_action', {}), 'done');
    assert.equal(await client.host('shell_exec', {}), 'done');
    await assert.rejects(client.request('get_status', {}), hasCode('TIMEOUT'));
  });

  it('reports DAEMON_UNREACHABLE only when the connection was refused', async () => {
    const free = await droppingServer();
    await cleanups.pop()?.();
    await assert.rejects(new ControlClient(free.port, TOKEN).request('run_action', {}), hasCode('DAEMON_UNREACHABLE'));

    const dropping = await droppingServer();
    await assert.rejects(new ControlClient(dropping.port, TOKEN).request('run_action', {}), (error: BridgeError) => {
      assert.equal(error.code, 'CONNECTION_LOST');
      assert.match(error.message, /page_snapshot/);
      return true;
    });
  });

  it('reports CONNECTION_LOST when the daemon dies in the middle of its answer', { timeout: 5000 }, async () => {
    const server = createServer(socket => {
      socket.on('error', () => undefined);
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n{"ok"', () => socket.destroy());
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise(resolve => server.close(resolve)));
    const { port } = server.address() as AddressInfo;

    await assert.rejects(new ControlClient(port, TOKEN).request('run_task', {}), hasCode('CONNECTION_LOST'));
  });

  it('sends an action once when the daemon drops the connection, and restarts the daemon for the next call', async () => {
    for (const method of ['run_action', 'run_task'] as const) {
      const dropping = await droppingServer();
      let ensured = 0;
      const requester = new DaemonRequester(new ControlClient(dropping.port, TOKEN), async () => {
        ensured += 1;
        return true;
      });

      await assert.rejects(requester.request(method, {}), hasCode('CONNECTION_LOST'));

      assert.equal(dropping.delivered(), 1, method);
      assert.equal(ensured, 1, method);
    }
  });

  it('sends a read again when the daemon drops the connection', async () => {
    const dropping = await droppingServer();
    const requester = new DaemonRequester(new ControlClient(dropping.port, TOKEN), async () => true);

    await assert.rejects(requester.request('list_tabs', {}), hasCode('CONNECTION_LOST'));

    assert.equal(dropping.delivered(), 2);
  });

  it('stops at once while a host tool is still running', async () => {
    const server = new ControlServer({
      port: 0,
      token: TOKEN,
      target: { request: async () => null, host: () => new Promise(() => {}), extensionConnectedSince: () => null },
      describe: () => ({}),
      onShutdown: () => {},
    });
    await server.start();
    const running = new ControlClient(server.getPort(), TOKEN).host('shell_exec', {});
    const rejected = assert.rejects(running, hasCode('CONNECTION_LOST'));
    await sleep(50);

    const startedAt = Date.now();
    await server.stop();

    await rejected;
    assert.ok(Date.now() - startedAt < 3000);
  });
});
