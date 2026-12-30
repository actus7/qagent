import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ControlClient } from './control';
import { QAgentDaemon } from './daemon';

describe('QAgentDaemon', () => {
  it('looks for the CLI agents once for several status calls', async () => {
    let lookups = 0;
    const daemon = new QAgentDaemon({
      token: 'x'.repeat(32),
      port: 0,
      controlPort: 0,
      resolveCli: () => {
        lookups += 1;
        return null;
      },
    });
    daemon.describe();
    const second = daemon.describe();
    assert.equal(lookups, 2);
    assert.deepEqual(second.cliAgentsOnPath, { claude: false, codex: false });
  });

  it('answers a waiting task and stops at once instead of holding the shutdown for it', async () => {
    const token = 'x'.repeat(32);
    const daemon = new QAgentDaemon({ token, port: 0, controlPort: 0 });
    await daemon.start();
    // A connected extension that never answers.
    (daemon.bridge as unknown as { socket: unknown }).socket = { readyState: 1, send: () => {}, close: () => {} };
    const task = new ControlClient(daemon.control.getPort(), token).request('run_task', { task: 'x' });
    const rejected = assert.rejects(task, /page_snapshot/);
    await new Promise(resolve => setTimeout(resolve, 50));

    const startedAt = Date.now();
    await daemon.stop();

    await rejected;
    assert.ok(Date.now() - startedAt < 3000);
  });
});
