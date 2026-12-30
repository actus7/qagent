import { describe, expect, it, vi } from 'vitest';
import {
  MAX_READ_LIMIT,
  RingBuffer,
  filterConsoleEntries,
  filterNetworkEntries,
  formatConsoleEntries,
  formatNetworkEntries,
  formatConsoleStack,
  formatErrorStack,
  formatRequestDetail,
  readBodyText,
  redactHeaders,
  redactUrl,
  toConsoleLevel,
  truncateText,
  type ConsoleEntry,
  type NetworkEntry,
} from '../page-telemetry';

function consoleEntry(level: ConsoleEntry['level'], text: string, timestamp = 0): ConsoleEntry {
  return { level, text, timestamp };
}

function networkEntry(url: string, overrides: Partial<NetworkEntry> = {}): NetworkEntry {
  return {
    id: 1,
    method: 'GET',
    url,
    resourceType: 'fetch',
    status: 200,
    mimeType: 'application/json',
    failure: null,
    durationMs: 5,
    startedAt: 0,
    ...overrides,
  };
}

describe('RingBuffer', () => {
  it('keeps only the most recent items once full', () => {
    const buffer = new RingBuffer<number>(3);
    [1, 2, 3, 4, 5].forEach(n => buffer.push(n));
    expect(buffer.toArray()).toEqual([3, 4, 5]);
  });

  it('returns a copy and clears on demand', () => {
    const buffer = new RingBuffer<number>(3);
    buffer.push(1);
    buffer.toArray().push(99);
    expect(buffer.toArray()).toEqual([1]);
    buffer.clear();
    expect(buffer.toArray()).toEqual([]);
  });
});

describe('redactUrl', () => {
  it('strips userinfo and the fragment', () => {
    expect(redactUrl('https://alice:hunter2@example.com/path#frag')).toBe('https://example.com/path');
  });

  it('redacts query values whose names look sensitive and keeps the rest', () => {
    const redacted = redactUrl('https://api.test/items?page=2&access_token=abc&apiKey=xyz&sig=111&design=blue');
    const params = new URL(redacted).searchParams;
    expect(params.get('page')).toBe('2');
    expect(params.get('access_token')).toBe('REDACTED');
    expect(params.get('apiKey')).toBe('REDACTED');
    expect(params.get('sig')).toBe('REDACTED');
    expect(params.get('design')).toBe('blue');
  });

  it('redacts password, session and secret parameters', () => {
    const redacted = redactUrl('https://x.test/?password=p&session=s&client_secret=c');
    expect(redacted).not.toContain('=p');
    expect(redacted).not.toContain('=s&');
    expect(redacted).not.toContain('=c');
  });

  it('omits data URLs and reports unparseable input', () => {
    expect(redactUrl('data:text/plain;base64,AAAA')).toBe('data:[omitted]');
    expect(redactUrl('not a url')).toBe('[unparseable url]');
  });
});

describe('console helpers', () => {
  it('maps puppeteer console types to the levels the model can filter on', () => {
    expect(toConsoleLevel('warn')).toBe('warning');
    expect(toConsoleLevel('assert')).toBe('error');
    expect(toConsoleLevel('verbose')).toBe('debug');
    expect(toConsoleLevel('table')).toBe('log');
  });

  it('filters by level and case-insensitive pattern, returning the latest matches', () => {
    const entries = [
      consoleEntry('error', 'Boom one'),
      consoleEntry('log', 'boom two'),
      consoleEntry('error', 'other'),
      consoleEntry('error', 'BOOM three'),
    ];
    expect(filterConsoleEntries(entries, { level: 'error', pattern: 'boom' }).map(e => e.text)).toEqual([
      'Boom one',
      'BOOM three',
    ]);
    expect(filterConsoleEntries(entries, { limit: 2 }).map(e => e.text)).toEqual(['other', 'BOOM three']);
  });

  it('caps the requested limit', () => {
    const many = Array.from({ length: 300 }, (_, i) => consoleEntry('log', `m${i}`));
    expect(filterConsoleEntries(many, { limit: 10_000 })).toHaveLength(MAX_READ_LIMIT);
  });

  it('truncates long text', () => {
    expect(truncateText('abcdef', 3)).toBe('abc...');
    expect(truncateText('abc', 3)).toBe('abc');
  });

  it('formats entries with level and clock time', () => {
    const line = formatConsoleEntries([consoleEntry('error', 'boom', Date.UTC(2026, 0, 1, 10, 20, 30))]);
    expect(line).toBe('10:20:30 [error] boom');
  });
});

describe('network helpers', () => {
  const entries = [
    networkEntry('https://a.test/ok'),
    networkEntry('https://a.test/missing', { status: 404 }),
    networkEntry('https://b.test/down', { status: null, failure: 'net::ERR_CONNECTION_REFUSED' }),
    networkEntry('https://b.test/pending', { status: null }),
  ];

  it('keeps only failed requests when onlyFailed is set', () => {
    expect(filterNetworkEntries(entries, { onlyFailed: true }).map(e => e.url)).toEqual([
      'https://a.test/missing',
      'https://b.test/down',
    ]);
  });

  it('filters by URL pattern', () => {
    expect(filterNetworkEntries(entries, { urlPattern: 'B.TEST' })).toHaveLength(2);
  });

  it('formats failures and statuses', () => {
    const text = formatNetworkEntries(entries.slice(1, 3));
    expect(text).toContain('#1 GET https://a.test/missing -> 404');
    expect(text).toContain('FAILED (net::ERR_CONNECTION_REFUSED)');
  });
});

describe('console stacks', () => {
  it('formats the top three call frames 1-based with redacted URLs', () => {
    const stack = formatConsoleStack([
      { url: 'https://a.test/app.js?token=x', lineNumber: 9, columnNumber: 4 },
      { url: '', lineNumber: 1 },
      { url: 'https://a.test/b.js', lineNumber: 0, columnNumber: 0 },
      { url: 'https://a.test/c.js', lineNumber: 0 },
      { url: 'https://a.test/d.js', lineNumber: 0 },
    ]);
    expect(stack?.split('\n')).toEqual([
      'at https://a.test/app.js?token=REDACTED:10:5',
      'at https://a.test/b.js:1:1',
      'at https://a.test/c.js:1:1',
    ]);
  });

  it('keeps only the frame lines of an Error.stack', () => {
    const stack = formatErrorStack(
      'TypeError: boom\n    at run (https://a.test/x.js?sig=1:3:7)\n    at https://a.test/y.js:1:1',
    );
    expect(stack).toBe('at run (https://a.test/x.js?sig=REDACTED:3:7)\nat https://a.test/y.js:1:1');
    expect(formatErrorStack(undefined)).toBeUndefined();
  });

  it('prints the stack only when asked', () => {
    const entry = { ...consoleEntry('error', 'boom', Date.UTC(2026, 0, 1, 10, 20, 30)), stack: 'at a.js:1:1' };
    expect(formatConsoleEntries([entry])).toBe('10:20:30 [error] boom');
    expect(formatConsoleEntries([entry], true)).toBe('10:20:30 [error] boom\n    at a.js:1:1');
  });
});

describe('request detail', () => {
  it('redacts credential headers and keeps the rest', () => {
    expect(
      redactHeaders({ Authorization: 'Bearer x', cookie: 'a=1', 'x-api-key': 'k', 'content-type': 'application/json' }),
    ).toEqual({
      Authorization: 'REDACTED',
      cookie: 'REDACTED',
      'x-api-key': 'REDACTED',
      'content-type': 'application/json',
    });
  });

  it('reads text bodies truncated, skips binary ones and survives an evicted body', async () => {
    const body = (text: string) => ({ text: async () => text });
    expect(await readBodyText(body('{"error":"nope"}'), 'application/json')).toBe('{"error":"nope"}');
    expect((await readBodyText(body('x'.repeat(5000)), 'text/plain')).length).toBe(4003);
    expect(await readBodyText(body('PNG'), 'image/png')).toContain('not shown');
    expect(await readBodyText(null, 'application/json')).toContain('no response');
    const gone = { text: async () => Promise.reject(new Error('No resource with given identifier')) };
    expect(await readBodyText(gone, 'application/json')).toContain('no longer available');
  });

  it('gives up on a body that never ends', async () => {
    vi.useFakeTimers();
    try {
      const stream = { text: () => new Promise<string>(() => {}) };
      const read = readBodyText(stream, 'text/event-stream');
      await vi.runAllTimersAsync();
      expect(await read).toContain('still streaming');
    } finally {
      vi.useRealTimers();
    }
  });

  it('formats the summary line, both header blocks and the body', () => {
    const text = formatRequestDetail({
      entry: networkEntry('https://a.test/api', { id: 7, status: 500 }),
      requestHeaders: { authorization: 'secret' },
      responseHeaders: null,
      body: '{"error":"boom"}',
    });
    expect(text).toContain('#7 GET https://a.test/api -> 500');
    expect(text).toContain('authorization: REDACTED');
    expect(text).not.toContain('secret');
    expect(text).toContain('Response headers:\n  (none)');
    expect(text.endsWith('{"error":"boom"}')).toBe(true);
  });
});
