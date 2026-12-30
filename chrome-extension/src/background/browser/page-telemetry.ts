import type {
  ConsoleMessage,
  HTTPRequest,
  HTTPResponse,
  Page as PuppeteerPage,
} from 'puppeteer-core/internal/puppeteer-core-browser.js';
import { withTimeout } from './page-script';

const CONSOLE_BUFFER_SIZE = 200;
const NETWORK_BUFFER_SIZE = 200;
const DEFAULT_READ_LIMIT = 50;
export const MAX_READ_LIMIT = 200;
const MAX_TEXT_LENGTH = 500;
const MAX_URL_LENGTH = 500;
// Requests that never settle (long polls, streams) must not grow the in-flight map without bound.
const MAX_PENDING_REQUESTS = 500;
const REDACTED_VALUE = 'REDACTED';
const MAX_STACK_FRAMES = 3;
const MAX_BODY_LENGTH = 4000;
const BODY_TIMEOUT_MS = 5000;
// Header names that always carry credentials, on top of the SENSITIVE_PARAM_PATTERN match.
const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie']);
const TEXT_MIME_PATTERN = /^text\/|json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql/;

// Query parameter names that may carry credentials. Matched case-insensitively against the parameter name.
const SENSITIVE_PARAM_PATTERN =
  /token|key|auth|pass|pwd|secret|session|credential|jwt|cookie|otp|(^|[^a-z])sig(nature)?([^a-z]|$)/i;

type ConsoleLevel = 'log' | 'info' | 'warning' | 'error' | 'debug';

export interface ConsoleEntry {
  level: ConsoleLevel;
  text: string;
  timestamp: number;
  /** Top call frames, one per line, with credentials removed from their URLs. */
  stack?: string;
}

export interface NetworkEntry {
  /** Stable id for get_network_request; shown as #id. */
  id: number;
  method: string;
  url: string;
  resourceType: string;
  status: number | null;
  mimeType: string | null;
  failure: string | null;
  durationMs: number | null;
  startedAt: number;
}

export interface ConsoleReadOptions {
  level?: ConsoleLevel | null;
  pattern?: string | null;
  limit?: number | null;
  clear?: boolean | null;
  includeStack?: boolean | null;
}

export interface NetworkReadOptions {
  urlPattern?: string | null;
  onlyFailed?: boolean | null;
  limit?: number | null;
  clear?: boolean | null;
}

/** Fixed-capacity buffer that keeps only the most recent items. */
export class RingBuffer<T> {
  private items: T[] = [];

  constructor(private readonly capacity: number) {}

  push(item: T): void {
    this.items.push(item);
    const overflow = this.items.length - this.capacity;
    if (overflow > 0) this.items.splice(0, overflow);
  }

  toArray(): T[] {
    return [...this.items];
  }

  clear(): void {
    this.items = [];
  }
}

export function truncateText(text: string, maxLength: number = MAX_TEXT_LENGTH): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

export function toConsoleLevel(type: string): ConsoleLevel {
  if (type === 'error' || type === 'assert') return 'error';
  if (type === 'warn' || type === 'warning') return 'warning';
  if (type === 'info') return 'info';
  if (type === 'debug' || type === 'verbose') return 'debug';
  return 'log';
}

/**
 * Removes credentials from a URL before it is stored or shown to the model:
 * userinfo is dropped, sensitive query values are replaced, and the fragment is removed.
 */
export function redactUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return '[unparseable url]';
  }
  // Inline payloads can be large and are not useful for QA inspection.
  if (url.protocol === 'data:') return 'data:[omitted]';

  url.username = '';
  url.password = '';
  url.hash = '';
  const params = new URLSearchParams();
  url.searchParams.forEach((value, name) => {
    params.append(name, SENSITIVE_PARAM_PATTERN.test(name) ? REDACTED_VALUE : value);
  });
  url.search = params.toString();
  return truncateText(url.toString(), MAX_URL_LENGTH);
}

function mimeTypeOf(contentType: string | undefined): string | null {
  const mimeType = contentType?.split(';')[0]?.trim().toLowerCase();
  return mimeType || null;
}

function matchesText(value: string, pattern: string | null | undefined): boolean {
  if (!pattern) return true;
  return value.toLowerCase().includes(pattern.toLowerCase());
}

function normalizeLimit(limit: number | null | undefined): number {
  if (!limit || limit < 1) return DEFAULT_READ_LIMIT;
  return Math.min(Math.floor(limit), MAX_READ_LIMIT);
}

/** Returns the most recent matching entries, oldest first. */
export function filterConsoleEntries(entries: ConsoleEntry[], options: ConsoleReadOptions): ConsoleEntry[] {
  const matching = entries.filter(
    entry => (!options.level || entry.level === options.level) && matchesText(entry.text, options.pattern),
  );
  return matching.slice(-normalizeLimit(options.limit));
}

/** Returns the most recent matching entries, oldest first. */
export function filterNetworkEntries(entries: NetworkEntry[], options: NetworkReadOptions): NetworkEntry[] {
  const matching = entries.filter(entry => {
    if (!matchesText(entry.url, options.urlPattern)) return false;
    if (options.onlyFailed && !isFailedRequest(entry)) return false;
    return true;
  });
  return matching.slice(-normalizeLimit(options.limit));
}

function isFailedRequest(entry: NetworkEntry): boolean {
  return entry.failure !== null || (entry.status !== null && entry.status >= 400);
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(11, 19);
}

export function formatConsoleEntries(entries: ConsoleEntry[], includeStack = false): string {
  return entries
    .map(entry => {
      const line = `${formatClock(entry.timestamp)} [${entry.level}] ${entry.text}`;
      if (!includeStack || !entry.stack) return line;
      const frames = entry.stack.split('\n').map(frame => `    ${frame}`);
      return [line, ...frames].join('\n');
    })
    .join('\n');
}

/** Redacts every URL inside free text (stack frames), keeping the rest. */
function redactUrlsIn(text: string): string {
  // A trailing :line:col is kept apart, or a query value would swallow it and it would be redacted with the value.
  return text.replace(
    /(https?:\/\/[^\s)]+?)((?::\d+){1,2})?(?=[\s)]|$)/g,
    (_match, url: string, position: string | undefined) => `${redactUrl(url)}${position ?? ''}`,
  );
}

interface StackLocation {
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
}

/** Top frames of a console call site as `at url:line:col` lines. Puppeteer line/column numbers are 0-based. */
export function formatConsoleStack(locations: StackLocation[]): string | undefined {
  const frames = locations
    .filter(location => location.url)
    .slice(0, MAX_STACK_FRAMES)
    .map(
      location =>
        `at ${redactUrl(location.url ?? '')}:${(location.lineNumber ?? 0) + 1}:${(location.columnNumber ?? 0) + 1}`,
    );
  return frames.length > 0 ? frames.join('\n') : undefined;
}

/** Top frames of an Error.stack; the message line is dropped because it is already the entry text. */
export function formatErrorStack(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const frames = stack
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('at '))
    .slice(0, MAX_STACK_FRAMES)
    .map(line => truncateText(redactUrlsIn(line)));
  return frames.length > 0 ? frames.join('\n') : undefined;
}

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => {
      const sensitive = SENSITIVE_HEADERS.has(name.toLowerCase()) || SENSITIVE_PARAM_PATTERN.test(name);
      return [name, sensitive ? REDACTED_VALUE : truncateText(value)];
    }),
  );
}

export function isTextMime(mimeType: string | null): boolean {
  return mimeType !== null && TEXT_MIME_PATTERN.test(mimeType);
}

function formatHeaders(headers: Record<string, string> | null): string {
  const lines = Object.entries(redactHeaders(headers ?? {})).map(([name, value]) => `  ${name}: ${value}`);
  return lines.length > 0 ? lines.join('\n') : '  (none)';
}

export interface RequestDetail {
  entry: NetworkEntry;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string> | null;
  /** Response body text, or a note on why it is not shown. */
  body: string;
}

export function formatRequestDetail(detail: RequestDetail): string {
  return [
    formatNetworkEntries([detail.entry]),
    'Request headers:',
    formatHeaders(detail.requestHeaders),
    'Response headers:',
    formatHeaders(detail.responseHeaders),
    'Response body:',
    detail.body,
  ].join('\n');
}

interface BodySource {
  text(): Promise<string>;
}

/** Reads a response body for the model: text types only, truncated. Never throws. */
export async function readBodyText(response: BodySource | null, mimeType: string | null): Promise<string> {
  if (!response) return '(no response yet)';
  if (!isTextMime(mimeType)) return `(body not shown: ${mimeType ?? 'unknown'} content)`;
  let timedOut = false;
  try {
    // An event stream, or a request cut off by a reload, never delivers its body
    const text = await withTimeout(response.text(), BODY_TIMEOUT_MS, () => (timedOut = true));
    return truncateText(text, MAX_BODY_LENGTH);
  } catch {
    if (timedOut) return '(body not finished: the response is still streaming or was interrupted)';
    return '(body no longer available, e.g. after a navigation or for a redirect)';
  }
}

export function formatNetworkEntries(entries: NetworkEntry[]): string {
  return entries
    .map(entry => {
      const outcome =
        entry.failure !== null ? `FAILED (${entry.failure})` : entry.status !== null ? `${entry.status}` : 'pending';
      const duration = entry.durationMs !== null ? `${entry.durationMs}ms` : '-';
      const mime = entry.mimeType ?? '-';
      return `#${entry.id} ${entry.method} ${entry.url} -> ${outcome} [${entry.resourceType}, ${mime}, ${duration}]`;
    })
    .join('\n');
}

/**
 * Records console output, uncaught exceptions and HTTP requests of one tab while it is attached.
 * Only requests and messages after attach are visible; nothing is replayed.
 */
export class PageTelemetry {
  private readonly consoleBuffer = new RingBuffer<ConsoleEntry>(CONSOLE_BUFFER_SIZE);
  private readonly networkBuffer = new RingBuffer<NetworkEntry>(NETWORK_BUFFER_SIZE);
  private readonly pending = new Map<HTTPRequest, NetworkEntry>();
  // id -> request, for get_network_request; pruned to the network buffer size.
  private readonly requests = new Map<number, HTTPRequest>();
  private nextRequestId = 1;
  private cleanups: Array<() => void> = [];

  attach(page: PuppeteerPage): void {
    this.detach();
    this.consoleBuffer.clear();
    this.networkBuffer.clear();
    this.requests.clear();

    const onConsole = (message: ConsoleMessage) =>
      this.recordConsole(toConsoleLevel(message.type()), message.text(), formatConsoleStack(message.stackTrace()));
    const onPageError = (error: unknown) =>
      this.recordConsole(
        'error',
        `Uncaught ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? formatErrorStack(error.stack) : undefined,
      );
    const onRequest = (request: HTTPRequest) => this.recordRequest(request);
    const onResponse = (response: HTTPResponse) => this.recordResponse(response);
    const onFinished = (request: HTTPRequest) => this.settleRequest(request, null);
    const onFailed = (request: HTTPRequest) => this.settleRequest(request, request.failure()?.errorText ?? 'failed');

    page.on('console', onConsole);
    page.on('pageerror', onPageError);
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfinished', onFinished);
    page.on('requestfailed', onFailed);
    this.cleanups = [
      () => page.off('console', onConsole),
      () => page.off('pageerror', onPageError),
      () => page.off('request', onRequest),
      () => page.off('response', onResponse),
      () => page.off('requestfinished', onFinished),
      () => page.off('requestfailed', onFailed),
    ];
  }

  detach(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.pending.clear();
    this.requests.clear();
  }

  readConsole(options: ConsoleReadOptions): ConsoleEntry[] {
    const entries = filterConsoleEntries(this.consoleBuffer.toArray(), options);
    if (options.clear) this.consoleBuffer.clear();
    return entries;
  }

  readNetwork(options: NetworkReadOptions): NetworkEntry[] {
    const entries = filterNetworkEntries(this.networkBuffer.toArray(), options);
    if (options.clear) {
      this.networkBuffer.clear();
      this.requests.clear();
    }
    return entries.map(entry => ({ ...entry }));
  }

  /** Headers and body of one recorded request, or null when the id is unknown or already dropped. */
  async readRequestDetail(id: number): Promise<RequestDetail | null> {
    const entry = this.networkBuffer.toArray().find(candidate => candidate.id === id);
    const request = this.requests.get(id);
    if (!entry || !request) return null;
    const response = request.response();
    return {
      entry: { ...entry },
      requestHeaders: request.headers(),
      responseHeaders: response?.headers() ?? null,
      body: await readBodyText(response, entry.mimeType),
    };
  }

  private recordConsole(level: ConsoleLevel, text: string, stack?: string): void {
    this.consoleBuffer.push({ level, text: truncateText(text), timestamp: Date.now(), stack });
  }

  private recordRequest(request: HTTPRequest): void {
    const entry: NetworkEntry = {
      id: this.nextRequestId++,
      method: request.method(),
      url: redactUrl(request.url()),
      resourceType: request.resourceType(),
      status: null,
      mimeType: null,
      failure: null,
      durationMs: null,
      startedAt: Date.now(),
    };
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      const oldest = this.pending.keys().next().value;
      if (oldest) this.pending.delete(oldest);
    }
    this.pending.set(request, entry);
    this.networkBuffer.push(entry);
    this.requests.set(entry.id, request);
    if (this.requests.size > NETWORK_BUFFER_SIZE) {
      const oldest = this.requests.keys().next().value;
      if (oldest !== undefined) this.requests.delete(oldest);
    }
  }

  private recordResponse(response: HTTPResponse): void {
    const entry = this.pending.get(response.request());
    if (!entry) return;
    entry.status = response.status();
    entry.mimeType = mimeTypeOf(response.headers()['content-type']);
  }

  private settleRequest(request: HTTPRequest, failure: string | null): void {
    const entry = this.pending.get(request);
    if (!entry) return;
    this.pending.delete(request);
    entry.durationMs = Date.now() - entry.startedAt;
    entry.failure = failure;
  }
}
