import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DaemonRequester, ensureDaemon } from './mcp-server';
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
