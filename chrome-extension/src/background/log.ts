/// <reference types="vite/client" />

type LogLevel = 'debug' | 'info' | 'warning' | 'error';

const REDACTED = '[REDACTED]';
const MAX_REDACTION_DEPTH = 4;
const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|token|secret|password|authorization|cookie|session|private[_-]?key|bearer)/i;
// Matched inside any string (messages, stacks, URLs, page text), not only when the whole string is a secret.
// Page text is hostile and can be long: each pattern must stay linear (no start inside a run another start scans).
const SECRET_PATTERNS: RegExp[] = [
  // With a digit: "sk-loading-placeholder-row" and "/sk-kosice-byty-na-predaj" are a class and an address
  /\bsk-(?=[a-z_-]{0,80}\d)[a-z0-9_-]{16,}/gi,
  // GitHub, AWS and Slack keys
  /\b(?:gh[oprsu]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,})/g,
  /\bbearer\s+[a-z0-9\-._~+/]{16,}=*/gi,
  /AIza[0-9A-Za-z\-_]{20,}/g,
  // JSON Web Token: header.payload.signature
  /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  // The key body goes too, as real or JSON-escaped lines
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s\\]*/g,
  /\b(authorization\s*[:=]\s*(?:basic|bearer)\s+)[^\s"'<>\\]+/gi,
  // name=value in a query, a fragment, a cookie or a form body: ?api_key=..., auth_token=...; password=...
  /(?<![\w.-])([\w.-]{0,64}(?:api[_-]?key|token|secret|password|passwd|session[_-]?id|sessid|sid)=)[^;&#\s"'<>\\]+/gi,
  // JSON passwords, whatever they look like: "password":"correct horse"
  /("(?!forgot|reset)(?:[\w-]{0,64}[_-])?(?:\w{0,32}password|passwd|pwd|client[_-]?secret)\\*"\s*:\s*\\*")[^"\\]+/gi,
  // JSON value under another sensitive key, also when the JSON is itself inside a string: "access_token":"...". Page
  // cursors ("next_page_token") and translation keys ("auth.token.title") are no secrets.
  /("(?!\w{0,32}page_?token)[\w-]*(?:api[_-]?key|token|secret|password|authorization|cookie|session(?:[_-]?id)?|private[_-]?key)\\*"\s*:\s*\\*"(?:(?:basic|bearer)\s+)?)(?![a-z-]{1,40}(?:\.[a-z-]{1,40}){1,6}\\*")(?:(?=[^"\\\s]{0,64}\d)[^"\\\s]{8,}|[^"\\\s]{16,})/gi,
];

interface Logger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warning: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  group: (label: string) => void;
  groupEnd: () => void;
}

export interface LogEntry {
  namespace: string;
  level: LogLevel;
  args: unknown[];
  timestamp: number;
}

type LogListener = (entry: LogEntry) => void;

let verboseLoggingEnabled = false;
const logListeners = new Set<LogListener>();

/** Replaces credentials (API keys, tokens, private keys) in any text with [REDACTED]. */
function redactSecrets(value: string): string {
  return SECRET_PATTERNS.reduce(
    (text, pattern) =>
      text.replace(pattern, (match: string, queryPrefix?: unknown) =>
        typeof queryPrefix === 'string' ? `${queryPrefix}${REDACTED}` : REDACTED,
      ),
    value,
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Object.prototype.toString.call(value) === '[object Object]';
}

// Page text, DOM trees and data URLs reach the logger; running the secret regexes over megabytes blocks the worker
const MAX_LOG_STRING_CHARS = 8_000;

function redactLogValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return redactSecrets(
      value.length > MAX_LOG_STRING_CHARS
        ? `${value.slice(0, MAX_LOG_STRING_CHARS)}…[${value.length - MAX_LOG_STRING_CHARS} more chars]`
        : value,
    );
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (depth >= MAX_REDACTION_DEPTH) {
    return '[Truncated]';
  }

  if (seen.has(value)) {
    return '[Circular]';
  }

  seen.add(value);

  if (value instanceof Error) {
    // A string, not an object: chrome://extensions renders object arguments as "[object Object]"
    const headline = `${value.name}: ${value.message}`;
    // V8 stacks already start with the headline
    const text = value.stack?.startsWith(headline)
      ? value.stack
      : `${headline}${value.stack ? `\n${value.stack}` : ''}`;
    const cause = value.cause instanceof Error ? `\ncaused by: ${value.cause.name}: ${value.cause.message}` : '';
    return redactSecrets(`${text}${cause}`);
  }

  if (Array.isArray(value)) {
    return value.map(item => redactLogValue(item, depth + 1, seen));
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const redacted: Record<string, unknown> = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    redacted[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : redactLogValue(nestedValue, depth + 1, seen);
  }
  return redacted;
}

const sanitizeLogArgs = (args: unknown[]) => args.map(arg => redactLogValue(arg));

const shouldEmitDebugLogs = () => import.meta.env.DEV || verboseLoggingEnabled;

const emitLogEntry = (entry: LogEntry) => {
  for (const listener of logListeners) {
    try {
      listener(entry);
    } catch (error) {
      console.error('[Logger] Failed to notify listener', error);
    }
  }
};

const logAndPublish = (namespace: string, level: LogLevel, sink: (...args: unknown[]) => void, args: unknown[]) => {
  if (level === 'debug' && !shouldEmitDebugLogs()) {
    return;
  }

  const sanitizedArgs = sanitizeLogArgs(args);
  sink(...sanitizedArgs);
  emitLogEntry({
    namespace,
    level,
    args: sanitizedArgs,
    timestamp: Date.now(),
  });
};

const createLogger = (namespace: string): Logger => {
  const prefix = `[${namespace}]`;

  // Bind console methods directly to preserve call stack and show correct line numbers
  const boundDebug = console.debug.bind(console, prefix);
  const boundInfo = console.info.bind(console, prefix);
  const boundWarn = console.warn.bind(console, prefix);
  const boundError = console.error.bind(console, prefix);
  const boundGroup = console.group.bind(console);
  const boundGroupEnd = console.groupEnd.bind(console);

  return {
    debug: (...args: unknown[]) => logAndPublish(namespace, 'debug', boundDebug, args),
    info: (...args: unknown[]) => logAndPublish(namespace, 'info', boundInfo, args),
    warning: (...args: unknown[]) => logAndPublish(namespace, 'warning', boundWarn, args),
    error: (...args: unknown[]) => logAndPublish(namespace, 'error', boundError, args),
    group: (label: string) => boundGroup(`${prefix} ${label}`),
    groupEnd: boundGroupEnd,
  };
};

// Create default logger
const logger = createLogger('Agent');

const setVerboseLoggingEnabled = (enabled: boolean) => {
  verboseLoggingEnabled = enabled;
};

const isVerboseLoggingEnabled = () => verboseLoggingEnabled;

const subscribeLogEntries = (listener: LogListener) => {
  logListeners.add(listener);
  return () => logListeners.delete(listener);
};

export type { Logger, LogLevel };
export {
  createLogger,
  logger,
  redactLogValue,
  redactSecrets,
  setVerboseLoggingEnabled,
  isVerboseLoggingEnabled,
  subscribeLogEntries,
};
