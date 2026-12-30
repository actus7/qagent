import { MCP_BRIDGE_DEFAULT_PORT } from './mcp-bridge-protocol';

/**
 * Substitutions of `options_mcp_setupPrompt`: the token, then the environment arguments of `claude mcp add` and
 * `codex mcp add`. The daemon reads its port only from the environment of the process that starts it, so another port
 * has to be part of the registration.
 */
export function mcpSetupSubstitutions(token: string, port: number): string[] {
  if (port === MCP_BRIDGE_DEFAULT_PORT) return [token, '', ''];
  return [token, ` -e QAGENT_MCP_PORT=${port}`, ` --env QAGENT_MCP_PORT=${port}`];
}
