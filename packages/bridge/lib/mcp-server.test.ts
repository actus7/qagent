import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createToolsPoll, DaemonRequester, ensureDaemon } from './mcp-server';
import { BridgeError } from './protocol';
import type { ControlClient } from './control';

/** A control client whose daemon is up only once `daemon.up` is set (as after spawning it). */
function fakeControl(daemon: { up: boolean }) {
  const unreachable = () => new BridgeError('DAEMON_UNREACHABLE', 'No QAgent daemon answers on the control port');
  return {
    status: async () => {
      if (!daemon.up) throw unreachable();
      return {};
    },
    request: async (method: string) => {
      if (!daemon.up) throw unreachable();
      return `daemon:${method}`;
    },
  } as unknown as ControlClient;
}

describe('ensureDaemon', () => {
  it('does not start a second daemon when one already answers', async () => {
    let starts = 0;
    const ok = await ensureDaemon(fakeControl({ up: true }), () => (starts += 1));

    assert.equal(ok, true);
    assert.equal(starts, 0);
  });

  it('starts the daemon when none answers and waits for it', async () => {
    const daemon = { up: false };
    const ok = await ensureDaemon(fakeControl(daemon), () => (daemon.up = true));

    assert.equal(ok, true);
  });

  it('gives up after the timeout when the daemon cannot start', async () => {
    const ok = await ensureDaemon(fakeControl({ up: false }), () => {}, 300);

    assert.equal(ok, false);
  });
});

describe('ensureDaemon with a daemon that is up but does not serve', () => {
  for (const code of ['TIMEOUT', 'UNAUTHORIZED']) {
    it(`does not start a second daemon on ${code}`, async () => {
      const control = {
        status: async () => {
          throw new BridgeError(code, 'x');
        },
      } as unknown as ControlClient;
      let starts = 0;
      assert.equal(await ensureDaemon(control, () => (starts += 1), 300), true);
      assert.equal(starts, 0);
    });
  }
});

describe('createToolsPoll', () => {
  function pollWith(status: () => Record<string, unknown>, refresh: () => Promise<boolean | null>) {
    const log: string[] = [];
    const control = {
      status: async () => {
        log.push('status');
        return status();
      },
    } as unknown as ControlClient;
    const poll = createToolsPoll(
      new DaemonRequester(control, async () => true),
      {
        refreshActions: async () => {
          log.push('list_actions');
          return refresh();
        },
      },
      () => log.push('notified'),
    );
    return { poll, log };
  }

  it('sends one status request when the extension connection did not change', async () => {
    const { poll, log } = pollWith(
      () => ({ extensionConnected: true, extensionConnectedSince: 'a' }),
      async () => true,
    );
    await poll();
    assert.deepEqual(log.splice(0), ['status', 'list_actions', 'notified']);
    await poll();
    assert.deepEqual(log, ['status']);
  });

  it('reads the actions again after the extension reconnects, and after a failed read', async () => {
    let since = 'a';
    let answer: boolean | null = null;
    const { poll, log } = pollWith(
      () => ({ extensionConnected: true, extensionConnectedSince: since }),
      async () => answer,
    );
    await poll();
    answer = false;
    await poll();
    await poll();
    since = 'b';
    await poll();
    assert.equal(log.filter(entry => entry === 'list_actions').length, 3);
  });

  it('asks for nothing else while the extension is away or the daemon is down', async () => {
    const away = pollWith(
      () => ({ extensionConnected: false, extensionConnectedSince: null }),
      async () => true,
    );
    await away.poll();
    assert.deepEqual(away.log, ['status']);
    const down = pollWith(
      () => {
        throw new BridgeError('DAEMON_UNREACHABLE', 'down');
      },
      async () => true,
    );
    await down.poll();
    assert.deepEqual(down.log, ['status']);
  });

  it('keeps reading the actions from an older daemon that does not say when the extension connected', async () => {
    const { poll, log } = pollWith(
      () => ({ extensionConnected: true }),
      async () => false,
    );
    await poll();
    await poll();
    assert.equal(log.filter(entry => entry === 'list_actions').length, 2);
  });
});

describe('DaemonRequester', () => {
  it('restarts a daemon that went away and retries the request', async () => {
    const daemon = { up: false };
    const requester = new DaemonRequester(fakeControl(daemon), async () => (daemon.up = true));

    assert.equal(await requester.request('get_status', {}), 'daemon:get_status');
  });

  it('reports DAEMON_NOT_RUNNING when the daemon cannot be started', async () => {
    const requester = new DaemonRequester(fakeControl({ up: false }), async () => false);

    await assert.rejects(requester.request('get_status', {}), (error: BridgeError) => {
      assert.equal(error.code, 'DAEMON_NOT_RUNNING');
      return true;
    });
  });

  it('passes daemon errors such as EXTENSION_NOT_CONNECTED through unchanged', async () => {
    const control = {
      request: async () => {
        throw new BridgeError('EXTENSION_NOT_CONNECTED', 'open Chrome');
      },
    } as unknown as ControlClient;
    let ensured = false;
    const requester = new DaemonRequester(control, async () => (ensured = true));

    await assert.rejects(requester.request('get_status', {}), /open Chrome/);
    assert.equal(ensured, false);
  });
});
