// The `qagent` command line: start, mcp, pair, status, stop.
import { constants, getPriority, setPriority } from 'node:os';
import { ensureToken, configFilePath, readToken, rotateToken, stateDirFrom } from './config';
import { ControlClient } from './control';
import { QAgentDaemon } from './daemon';
import { runMcpServer } from './mcp-server';
import { BridgeError, CONTROL_DEFAULT_PORT, MCP_BRIDGE_DEFAULT_HOST, MCP_BRIDGE_DEFAULT_PORT } from './protocol';
import { extensionDirIn, startAutoUpdate, updateExtension } from './update';
import { PACKAGE_VERSION } from './version';

// Someone waits at the terminal for this answer, and a healthy daemon needs milliseconds.
const CLI_TIMEOUT_MS = 10_000;

const USAGE = `qagent ${PACKAGE_VERSION} - local bridge between QAgent (Chrome extension) and MCP clients and CLI agents

Commands:
  qagent start [--port N] [--control-port N]   run the daemon in the foreground (Ctrl+C stops it)
  qagent mcp                                   MCP server over stdio for Claude Code, Codex, ...
  qagent pair [--rotate]                       show the shared token (or create / rotate it) and the setup steps
  qagent status                                report the running daemon
  qagent stop                                  stop the running daemon
  qagent update                                keep an unpacked extension up to date without the Chrome Web Store

Environment: QAGENT_HOME (state directory, default ~/.qagent), QAGENT_MCP_TOKEN (token override),
QAGENT_MCP_PORT (extension port, default ${MCP_BRIDGE_DEFAULT_PORT}), QAGENT_CONTROL_PORT (default ${CONTROL_DEFAULT_PORT}),
QAGENT_CLAUDE_BIN / QAGENT_CODEX_BIN (CLI executables when they are not on PATH).`;

interface Flags {
  positional: string[];
  values: Map<string, string>;
  switches: Set<string>;
}

/** Splits `--name value` and `--switch` from positional words. Unknown flags are kept, not rejected. */
export function parseFlags(args: string[]): Flags {
  const flags: Flags = { positional: [], values: new Map(), switches: new Set() };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      flags.positional.push(arg);
      continue;
    }
    const next = args[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.values.set(arg.slice(2), next);
      index += 1;
    } else {
      flags.switches.add(arg.slice(2));
    }
  }
  return flags;
}

function portFrom(flags: Flags, name: string, fallback: number): number {
  const raw = flags.values.get(name);
  if (raw === undefined) return fallback;
  const port = Number.parseInt(raw, 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error(`--${name} must be a port from 1024 to 65535`);
  return port;
}

function controlPortFromEnv(env: NodeJS.ProcessEnv): number {
  const port = Number.parseInt(env.QAGENT_CONTROL_PORT ?? String(CONTROL_DEFAULT_PORT), 10);
  return Number.isInteger(port) ? port : CONTROL_DEFAULT_PORT;
}

/**
 * Windows Task Scheduler starts programs below normal priority, and a busy computer then starves the daemon for
 * minutes. A refused change is not worth failing the start.
 */
export function raiseToNormalPriority(set: (priority: number) => void = setPriority): void {
  const normal = constants.priority.PRIORITY_NORMAL;
  try {
    // Higher numbers mean lower priority.
    if (getPriority() > normal) set(normal);
  } catch (error) {
    console.error(`qagent: could not raise the priority: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function start(flags: Flags, env: NodeJS.ProcessEnv, out: (line: string) => void): Promise<number> {
  raiseToNormalPriority();
  const { token, created } = ensureToken(env);
  const daemon = new QAgentDaemon({
    token,
    port: portFrom(flags, 'port', Number.parseInt(env.QAGENT_MCP_PORT ?? String(MCP_BRIDGE_DEFAULT_PORT), 10)),
    controlPort: portFrom(flags, 'control-port', controlPortFromEnv(env)),
    version: PACKAGE_VERSION,
  });
  await daemon.start();
  out(`QAgent daemon ${PACKAGE_VERSION} started (pid ${process.pid}).`);
  out(`  extension bridge: ${daemon.bridge.getAddress()} (the extension connects here)`);
  out(`  control channel:  127.0.0.1:${daemon.control.getPort()} (MCP clients and qagent status)`);
  if (created) out(`  token created in ${configFilePath(env)}; run "qagent pair" to see it.`);
  out('Press Ctrl+C or run "qagent stop" to stop.');
  startAutoUpdate(
    { dir: extensionDirIn(stateDirFrom(env)), request: method => daemon.bridge.request(method, {}) },
    out,
  );
  const stop = () => daemon.stop();
  process.once('SIGINT', () => void stop().then(() => process.exit(0)));
  process.once('SIGTERM', () => void stop().then(() => process.exit(0)));
  await daemon.untilShutdown();
  await stop();
  out('QAgent daemon stopped.');
  return 0;
}

function pair(flags: Flags, env: NodeJS.ProcessEnv, out: (line: string) => void): number {
  const token = flags.switches.has('rotate') ? rotateToken(env) : ensureToken(env).token;
  const controlPort = controlPortFromEnv(env);
  // The daemon reads the extension port only from its environment, so another port goes into the registration.
  const port = env.QAGENT_MCP_PORT ?? String(MCP_BRIDGE_DEFAULT_PORT);
  const portArg = (flag: string) =>
    port === String(MCP_BRIDGE_DEFAULT_PORT) ? '' : ` ${flag} QAGENT_MCP_PORT=${port}`;
  out(`Shared token: ${token}`);
  out('');
  out('Setup:');
  out('  1. Load the QAgent extension (chrome://extensions, Developer mode, Load unpacked: dist/).');
  out('  2. In the extension: Settings > Integrations > "MCP client control (Claude Code, Codex)".');
  out('     Paste the token above, then turn it on.');
  out('  3. Nothing to start by hand: the first "qagent mcp" starts the shared daemon in the background.');
  out('  4. Register the MCP server in your CLI:');
  out(`       Claude Code:            claude mcp add qagent${portArg('-e')} -- qagent mcp`);
  out(`       Claude Code on Windows: claude mcp add qagent${portArg('-e')} -- cmd /c qagent mcp`);
  out(`       Codex:                  codex mcp add qagent${portArg('--env')} -- qagent mcp`);
  if (flags.switches.has('rotate')) {
    out('');
    out('The token was rotated: paste the new one in the extension and restart the open MCP clients.');
    out(`A daemon that is still running keeps the old token. End the process that listens on port ${controlPort}.`);
    out('Next time, run "qagent stop" before "qagent pair --rotate".');
  }
  return 0;
}

/** Says why the daemon did not do what was asked, and what to do about it. */
function daemonProblem(error: unknown, port: number): string {
  if (!(error instanceof BridgeError)) return `qagent: ${error instanceof Error ? error.message : String(error)}`;
  switch (error.code) {
    case 'DAEMON_UNREACHABLE':
      return 'QAgent daemon is not running. Start it with: qagent start';
    case 'TIMEOUT':
      return (
        'QAgent daemon is running but did not answer in time; the computer may be overloaded. Try again in a minute. ' +
        `If it still does not answer, end the process that listens on port ${port} and run: qagent start`
      );
    case 'CONNECTION_LOST':
      return 'QAgent daemon closed the connection without an answer. Check it again with: qagent status';
    default:
      return error.message;
  }
}

async function status(env: NodeJS.ProcessEnv, out: (line: string) => void, timeoutMs: number): Promise<number> {
  const token = readToken(env);
  if (!token) {
    out('No token configured. Run "qagent pair".');
    return 1;
  }
  const port = controlPortFromEnv(env);
  try {
    const report = await new ControlClient(port, token, MCP_BRIDGE_DEFAULT_HOST, timeoutMs).status();
    out(JSON.stringify(report, null, 2));
    return 0;
  } catch (error) {
    out(daemonProblem(error, port));
    return 1;
  }
}

async function stop(env: NodeJS.ProcessEnv, out: (line: string) => void, timeoutMs: number): Promise<number> {
  const token = readToken(env);
  if (!token) {
    out('No token configured; no daemon to stop.');
    return 1;
  }
  const port = controlPortFromEnv(env);
  try {
    await new ControlClient(port, token, MCP_BRIDGE_DEFAULT_HOST, timeoutMs).shutdown();
    out('Stop requested.');
    return 0;
  } catch (error) {
    out(daemonProblem(error, port));
    return 1;
  }
}

async function update(env: NodeJS.ProcessEnv, out: (line: string) => void, timeoutMs: number): Promise<number> {
  const dir = extensionDirIn(stateDirFrom(env));
  const { token } = ensureToken(env);
  const control = new ControlClient(controlPortFromEnv(env), token, MCP_BRIDGE_DEFAULT_HOST, timeoutMs);
  const { state, version, reloaded } = await updateExtension({ dir, request: method => control.request(method, {}) });
  if (state === 'waiting') {
    out(`Version ${version} is ready, but the extension is in use. Close its panel and options page and try again;`);
    out('the daemon also tries by itself every 30 minutes.');
    return 0;
  }
  out(state === 'updated' ? `The extension is now at ${version}.` : `The extension is up to date (${version}).`);
  if (reloaded) return 0;
  out(`Folder: ${dir}`);
  out('Load it once: chrome://extensions (or edge://extensions) > Developer mode > Load unpacked > that folder.');
  out('From then on the daemon updates it by itself. Turn off any other copy of QAgent in the same browser.');
  return 0;
}

/** Runs one command and returns the process exit code. */
export async function runCli(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  out = (line: string) => console.log(line),
  timeoutMs = CLI_TIMEOUT_MS,
): Promise<number> {
  const [command = 'help', ...rest] = args;
  const flags = parseFlags(rest);
  try {
    switch (command) {
      case 'start':
        return await start(flags, env, out);
      case 'mcp':
        await runMcpServer(env);
        return 0;
      case 'pair':
        return pair(flags, env, out);
      case 'status':
        return await status(env, out, timeoutMs);
      case 'stop':
        return await stop(env, out, timeoutMs);
      case 'update':
        return await update(env, out, timeoutMs);
      case 'help':
      case '--help':
      case '-h':
        out(USAGE);
        return 0;
      default:
        out(`Unknown command: ${command}\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    out(`qagent: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
