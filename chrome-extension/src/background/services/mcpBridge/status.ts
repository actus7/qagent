import { createLogger } from '../../log';

const logger = createLogger('background');

/** Session storage key the options page reads to show whether the daemon is connected. */
const MCP_BRIDGE_STATUS_KEY = 'mcpBridgeStatus';

/** Why the bridge is not connected: no daemon answers on the port, or the daemon uses another token. */
export type McpBridgeDisconnectReason = 'offline' | 'token';

export interface McpBridgeStatus {
  connected: boolean;
  reason?: McpBridgeDisconnectReason;
  updatedAt: number;
}

/** Publishes the connection state. Best effort: the bridge works without the status being visible. */
export async function publishBridgeStatus(connected: boolean, reason?: McpBridgeDisconnectReason): Promise<void> {
  const status: McpBridgeStatus = { connected, reason, updatedAt: Date.now() };
  try {
    await chrome.storage.session.set({ [MCP_BRIDGE_STATUS_KEY]: status });
  } catch (error) {
    logger.warning(`MCP bridge status not published: ${error instanceof Error ? error.message : String(error)}`);
  }
}
