// Minimal MCP (Model Context Protocol) server core: JSON-RPC 2.0 over newline-delimited stdio.
// Hand-written on purpose: only initialize, ping, tools/list, tools/call and notifications are needed.

export const MCP_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const PROGRESS_INTERVAL_MS = 10_000;

const JSON_RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpToolHost {
  listTools(): McpToolDefinition[] | Promise<McpToolDefinition[]>;
  /** `signal` aborts when the client cancels the call. */
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolResult>;
}

/** What one client connection needs besides answers: its calls in flight, and a way to send notifications. */
export interface McpSession {
  calls: Map<JsonRpcId, AbortController>;
  notify(method: string, params?: Record<string, unknown>): void;
}

export interface McpServerInfo {
  name: string;
  version: string;
  instructions?: string;
}

export function jsonRpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** Splits buffered stdin into complete lines. The trailing partial line is returned as `rest`. */
export function splitFrames(buffer: string): { frames: string[]; rest: string } {
  const lines = buffer.split('\n');
  const rest = lines.pop() ?? '';
  const frames = lines.map(line => line.trim()).filter(line => line.length > 0);
  return { frames, rest };
}

export function parseJsonRpcLine(
  line: string,
): { ok: true; message: unknown } | { ok: false; response: JsonRpcResponse } {
  try {
    return { ok: true, message: JSON.parse(line) };
  } catch {
    return { ok: false, response: jsonRpcError(null, JSON_RPC_ERROR.parse, 'Parse error: invalid JSON') };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readId(message: Record<string, unknown>): JsonRpcId {
  const id = message.id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

// Same limit as the extension's run_action schema; a longer name is cut rather than rejected.
const MAX_CLIENT_NAME_CHARS = 128;

/** The client name from an `initialize` request (clientInfo.name), or undefined for any other message. */
export function clientNameOf(message: unknown): string | undefined {
  if (!isRecord(message) || message.method !== 'initialize' || !isRecord(message.params)) return undefined;
  const info = message.params.clientInfo;
  if (!isRecord(info) || typeof info.name !== 'string') return undefined;
  return info.name.trim().slice(0, MAX_CLIENT_NAME_CHARS) || undefined;
}

function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
    ? requested
    : MCP_PROTOCOL_VERSION;
}

async function callToolSafely(
  host: McpToolHost,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<McpToolResult> {
  try {
    return await host.callTool(name, args, signal);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Tool failed';
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
}

/** Tells a client that asked for it that a long call is alive, so its own timeout does not give up on the call. */
function startProgress(session: McpSession | undefined, meta: unknown): () => void {
  const progressToken = isRecord(meta) ? meta.progressToken : undefined;
  if (!session || (typeof progressToken !== 'string' && typeof progressToken !== 'number')) return () => {};
  let progress = 0;
  const timer = setInterval(() => {
    progress += 1;
    session.notify('notifications/progress', { progressToken, progress });
  }, PROGRESS_INTERVAL_MS);
  return () => clearInterval(timer);
}

async function handleRequest(
  message: Record<string, unknown>,
  id: JsonRpcId,
  method: string,
  host: McpToolHost,
  server: McpServerInfo,
  session?: McpSession,
): Promise<JsonRpcResponse | null> {
  const params = isRecord(message.params) ? message.params : {};
  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiateProtocolVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: server.name, version: server.version },
          ...(server.instructions ? { instructions: server.instructions } : {}),
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: await host.listTools() } };
    case 'tools/call': {
      if (typeof params.name !== 'string') {
        return jsonRpcError(id, JSON_RPC_ERROR.invalidParams, 'tools/call requires a tool name');
      }
      if (!(await host.listTools()).some(tool => tool.name === params.name)) {
        return jsonRpcError(id, JSON_RPC_ERROR.invalidParams, `Unknown tool: ${params.name}`);
      }
      const args = isRecord(params.arguments) ? params.arguments : {};
      const controller = new AbortController();
      session?.calls.set(id, controller);
      const stopProgress = startProgress(session, params._meta);
      const result = await callToolSafely(host, params.name, args, controller.signal);
      stopProgress();
      session?.calls.delete(id);
      // MCP: a cancelled request gets no answer.
      return controller.signal.aborted ? null : { jsonrpc: '2.0', id, result };
    }
    default:
      return jsonRpcError(id, JSON_RPC_ERROR.methodNotFound, `Method not found: ${method}`);
  }
}

/**
 * Handles one decoded JSON-RPC message. Notifications (no id) never get a response.
 * Returns null when nothing must be written back.
 */
export async function handleJsonRpcMessage(
  message: unknown,
  host: McpToolHost,
  server: McpServerInfo,
  session?: McpSession,
): Promise<JsonRpcResponse | null> {
  if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return jsonRpcError(isRecord(message) ? readId(message) : null, JSON_RPC_ERROR.invalidRequest, 'Invalid Request');
  }
  const isNotification = message.id === undefined;
  if (isNotification) {
    if (message.method === 'notifications/cancelled' && isRecord(message.params)) {
      session?.calls.get(message.params.requestId as JsonRpcId)?.abort();
    }
    // notifications/initialized and other notifications need no answer.
    return null;
  }
  return handleRequest(message, readId(message), message.method, host, server, session);
}

/** Batch-aware wrapper: arrays are answered element by element, as older MCP clients may send them. */
export async function handleJsonRpcPayload(
  payload: unknown,
  host: McpToolHost,
  server: McpServerInfo,
  session?: McpSession,
): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (!Array.isArray(payload)) return handleJsonRpcMessage(payload, host, server, session);
  if (payload.length === 0) return jsonRpcError(null, JSON_RPC_ERROR.invalidRequest, 'Empty batch');
  const responses: JsonRpcResponse[] = [];
  for (const item of payload) {
    const response = await handleJsonRpcMessage(item, host, server, session);
    if (response) responses.push(response);
  }
  return responses.length > 0 ? responses : null;
}
