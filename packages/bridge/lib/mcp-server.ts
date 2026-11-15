// MCP server over stdio: `qagent mcp`. Stdout carries protocol frames only, so every log line goes to stderr.
// Every request goes to the shared daemon over the control channel; the daemon is started (detached) when none runs,
// so one bridge serves all MCP sessions and stays up when a session ends.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { ControlClient } from './control';
import { clientNameOf, handleJsonRpcPayload, parseJsonRpcLine, splitFrames, type JsonRpcResponse } from './jsonrpc';
import { BridgeError, CONTROL_DEFAULT_PORT, type McpBridgeMethod } from './protocol';
import { readToken, stateDirFrom } from './config';
import { createQaAgentToolHost, type BridgeRequester } from './tools';
import { readToolsCache, writeToolsCache } from './tools-cache';
import { PACKAGE_VERSION } from './version';
import { join } from 'node:path';

const DAEMON_START_TIMEOUT_MS = 8_000;
const DAEMON_POLL_MS = 200;
const TOOLS_REFRESH_MS = 15_000;

const SERVER_INFO = {
  name: 'qagent',
  version: PACKAGE_VERSION,
  instructions:
    'Drive the QAgent browser extension. page_* tools act on the page (page_info, page_click, page_fill, ...). ' +
    'qagent_run_task runs a whole task in the extension and waits for the answer.',
};

function log(message: string): void {
  process.stderr.write(`[qagent-mcp] ${message}\n`);
}

function writeResponse(response: JsonRpcResponse | JsonRpcResponse[]): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

function notifyToolsChanged(): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n`);
}

async function daemonAnswers(control: ControlClient): Promise<boolean> {
  try {
    await control.status();
    return true;
  } catch {
    return false;
  }
}

/**
 * Starts `qagent start` detached from this process, so the bridge the extension dials outlives this MCP session and
 * serves every MCP client at once. Its output goes to <state dir>/daemon.log.
 */
function spawnDaemon(env: NodeJS.ProcessEnv): void {
  const stateDir = stateDirFrom(env);
  mkdirSync(stateDir, { recursive: true });
  const logFd = openSync(join(stateDir, 'daemon.log'), 'a');
  try {
    const child = spawn(process.execPath, [join(__dirname, 'bin.js'), 'start'], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
      env,
    });
    child.unref();
  } finally {
    closeSync(logFd);
  }
}

/** Returns true once a daemon answers, starting one when none does. Two sessions racing start at most one bridge. */
export async function ensureDaemon(
  control: ControlClient,
  start: () => void,
  timeoutMs = DAEMON_START_TIMEOUT_MS,
): Promise<boolean> {
  if (await daemonAnswers(control)) return true;
  log('no daemon answered; starting one in the background');
  start();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, DAEMON_POLL_MS));
    if (await daemonAnswers(control)) return true;
  }
  return false;
}

/**
 * Forwards every request to the shared daemon. When the daemon is gone (stopped, crashed, or never started after a
 * reboot) it is started again and the request retried, so the MCP server keeps working whatever the extension or
 * other sessions do.
 */
export class DaemonRequester implements BridgeRequester {
  constructor(
    private readonly control: ControlClient,
    private readonly ensure: () => Promise<boolean>,
  ) {}

  /** Whether a daemon answers now; never starts one (for background polling after "qagent stop"). */
  isDaemonUp(): Promise<boolean> {
    return daemonAnswers(this.control);
  }

  async request(method: McpBridgeMethod, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.control.request(method, params);
    } catch (error) {
      if (!(error instanceof BridgeError) || error.code !== 'DAEMON_UNREACHABLE') throw error;
    }
    if (!(await this.ensure())) {
      throw new BridgeError(
        'DAEMON_NOT_RUNNING',
        'The QAgent daemon could not be started (see daemon.log in the qagent state directory). Another program may ' +
          'hold the extension port; an older "qagent mcp" from a session started before this update does: restart it.',
      );
    }
    return this.control.request(method, params);
  }
}

/** Connects to the shared daemon, starting it when needed. */
export async function connectRequester(env: NodeJS.ProcessEnv = process.env): Promise<DaemonRequester> {
  const token = readToken(env);
  if (!token) throw new Error('No token configured. Run "qagent pair" to create one.');
  const port = Number.parseInt(env.QAGENT_CONTROL_PORT ?? String(CONTROL_DEFAULT_PORT), 10);
  const control = new ControlClient(port, token);
  const ensure = () => ensureDaemon(control, () => spawnDaemon(env));
  if (await ensure()) log(`using the daemon on control port ${port}`);
  else log('the daemon did not start yet; it is retried on every request');
  return new DaemonRequester(control, ensure);
}

export async function runMcpServer(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  let requester: DaemonRequester;
  try {
    requester = await connectRequester(env);
  } catch (error) {
    // Without a token the extension cannot be authenticated: refuse to run open.
    log(`not started: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  // One stdio server serves one MCP client; its name arrives with `initialize`.
  let clientName: string | undefined;
  const host = createQaAgentToolHost(requester, {
    clientName: () => clientName,
    cachedCatalog: readToolsCache(env),
    saveCatalog: entries => {
      try {
        writeToolsCache(entries, env);
      } catch (error) {
        log(`could not save the tools cache: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });
  // The extension can connect (or be updated) any time after this server starts: re-read its action list
  // periodically and tell the client when it changed. Polling only reads a running daemon, so "qagent stop" sticks
  // until the client actually calls a tool.
  setInterval(() => {
    void requester.isDaemonUp().then(async up => {
      if (up && (await host.refreshActions())) notifyToolsChanged();
    });
  }, TOOLS_REFRESH_MS).unref();
  let buffer = '';

  const handleLine = async (line: string): Promise<void> => {
    const parsed = parseJsonRpcLine(line);
    if (!parsed.ok) {
      writeResponse(parsed.response);
      return;
    }
    clientName = clientNameOf(parsed.message) ?? clientName;
    const response = await handleJsonRpcPayload(parsed.message, host, SERVER_INFO);
    if (response) writeResponse(response);
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    const { frames, rest } = splitFrames(buffer + chunk);
    buffer = rest;
    for (const frame of frames) {
      // Requests run concurrently: a long run_task must not block tools/call for cancel_task.
      handleLine(frame).catch(error =>
        log(`request failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
  });
  process.stdin.on('end', () => {
    process.exit(0);
  });
}
