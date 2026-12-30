import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { constants, getPriority, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { raiseToNormalPriority, runCli } from './cli';
import { ControlServer } from './control';

const TOKEN = 'a'.repeat(32);
const OTHER_TOKEN = 'b'.repeat(32);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

describe('qagent status and stop', () => {
  let home = '';

  before(() => {
    home = mkdtempSync(join(tmpdir(), 'qagent-cli-'));
  });

  after(() => {
    rmSync(home, { recursive: true, force: true });
  });

  async function run(command: string, port: number, timeoutMs?: number): Promise<{ code: number; output: string }> {
    const lines: string[] = [];
    const env = { QAGENT_HOME: home, QAGENT_MCP_TOKEN: TOKEN, QAGENT_CONTROL_PORT: String(port) };
    const code = await runCli([command], env, line => lines.push(line), timeoutMs);
    return { code, output: lines.join('\n') };
  }

  for (const command of ['status', 'stop']) {
    it(`${command} says the daemon is not running and how to start it`, async () => {
      const { code, output } = await run(command, await freePort());
      assert.notEqual(code, 0);
      assert.match(output, /not running.*qagent start/);
    });

    it(`${command} says the daemon runs but did not answer in time`, async () => {
      const silent = createServer(socket => socket.on('error', () => undefined));
      await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
      const { port } = silent.address() as AddressInfo;
      const { code, output } = await run(command, port, 100);
      silent.close();
      assert.notEqual(code, 0);
      assert.match(output, /did not answer in time/);
      assert.match(output, new RegExp(`port ${port}`));
      assert.doesNotMatch(output, /not running/);
    });

    it(`${command} says the daemon uses another token`, async () => {
      const server = new ControlServer({
        port: 0,
        token: OTHER_TOKEN,
        target: { request: async () => null, host: async () => null, extensionConnectedSince: () => null },
        describe: () => ({}),
        onShutdown: () => {},
      });
      await server.start();
      const { code, output } = await run(command, server.getPort());
      await server.stop();
      assert.notEqual(code, 0);
      assert.match(output, /another token/);
      assert.match(output, new RegExp(`port ${server.getPort()}`));
      assert.doesNotMatch(output, /not running/);
      assert.ok(!output.includes(TOKEN) && !output.includes(OTHER_TOKEN));
    });
  }
});

describe('raiseToNormalPriority', () => {
  it(
    'lifts a process started below normal, as Windows Task Scheduler does',
    { skip: process.platform !== 'win32' },
    () => {
      setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
      raiseToNormalPriority();
      assert.equal(getPriority(), constants.priority.PRIORITY_NORMAL);
    },
  );

  it('keeps going when the system refuses the change', () => {
    raiseToNormalPriority(() => {
      throw new Error('EACCES');
    });
  });
});

describe('qagent pair', () => {
  it('names the real settings screen and the registration commands for the port in use', async () => {
    const home = mkdtempSync(join(tmpdir(), 'qagent-pair-'));
    const lines: string[] = [];
    const env = { QAGENT_HOME: home, QAGENT_MCP_PORT: '9333' };
    const code = await runCli(['pair', '--rotate'], env, line => lines.push(line));
    rmSync(home, { recursive: true, force: true });
    const output = lines.join('\n');
    assert.equal(code, 0);
    assert.match(output, /Settings > Integrations > "MCP client control \(Claude Code, Codex\)"/);
    assert.match(output, /claude mcp add qagent -e QAGENT_MCP_PORT=9333 -- qagent mcp/);
    assert.match(output, /claude mcp add qagent -e QAGENT_MCP_PORT=9333 -- cmd \/c qagent mcp/);
    assert.match(output, /codex mcp add qagent --env QAGENT_MCP_PORT=9333 -- qagent mcp/);
    assert.match(output, /run "qagent stop" before "qagent pair --rotate"/);
  });
});
