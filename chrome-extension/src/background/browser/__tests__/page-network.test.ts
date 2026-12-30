import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page as PuppeteerPage } from 'puppeteer-core/internal/puppeteer-core-browser.js';
import { isIgnoredUrl, waitForStableNetwork } from '../page-network';

describe('isIgnoredUrl', () => {
  it('ignores analytics and heartbeat requests', () => {
    expect(isIgnoredUrl('https://www.google-analytics.com/collect')).toBe(true);
    expect(isIgnoredUrl('https://app.example.com/api/ping')).toBe(true);
    expect(isIgnoredUrl('https://connect.facebook.com/plugins/like.php')).toBe(true);
  });

  it('does not ignore URLs that only contain a pattern inside a word', () => {
    expect(isIgnoredUrl('https://shop.example.com/shopping/cart')).toBe(false);
    expect(isIgnoredUrl('https://example.com/mapping/api')).toBe(false);
  });

  it('does not ignore first-party assets served from a CDN', () => {
    expect(isIgnoredUrl('https://d1234.cloudfront.net/app.js')).toBe(false);
  });
});

describe('waitForStableNetwork', () => {
  const POLL_EVERY_MS = 250;
  const RESPONSE_MS = 30;
  const config = { waitForNetworkIdlePageLoadTime: 0.3, maximumWaitPageLoadTime: 3 };
  const listeners = new Map<string, Set<(arg: unknown) => void>>();
  const emit = (event: string, arg: unknown) => listeners.get(event)?.forEach(listener => listener(arg));
  const page = {
    on: (event: string, listener: (arg: unknown) => void) =>
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
    off: (event: string, listener: (arg: unknown) => void) => listeners.get(event)?.delete(listener),
  } as unknown as PuppeteerPage;

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    listeners.clear();
  });

  /** Sends one request every POLL_EVERY_MS and returns how long the wait took. */
  const waitDuring = async (
    method: string,
    urlOf: (n: number) => string,
    bodyOf: (n: number) => string | undefined,
  ) => {
    let count = 0;
    const send = () => {
      const n = count++;
      const request = {
        resourceType: () => 'fetch',
        method: () => method,
        url: () => urlOf(n),
        headers: () => ({}),
        postData: () => bodyOf(n),
        hasPostData: () => method === 'POST',
      };
      emit('request', request);
      setTimeout(() => {
        emit('response', { request: () => request, headers: () => ({ 'content-type': 'application/json' }) });
        emit('requestfinished', request);
      }, RESPONSE_MS);
    };
    const start = Date.now();
    const timer = setInterval(send, POLL_EVERY_MS);
    const wait = waitForStableNetwork(page, config).then(() => {
      clearInterval(timer);
      return Date.now() - start;
    });
    send();
    await vi.runAllTimersAsync();
    return wait;
  };

  it('ends early when the same request repeats', async () => {
    expect(
      await waitDuring(
        'GET',
        () => 'https://app.test/api/status',
        () => undefined,
      ),
    ).toBeLessThan(500);
  });

  it('waits for repeated POSTs whose bodies differ, as GraphQL sends them', async () => {
    const elapsed = await waitDuring(
      'POST',
      () => 'https://app.test/graphql',
      n => `{"query":"q${n}"}`,
    );
    expect(elapsed).toBeGreaterThanOrEqual(3000);
  });

  it('waits for repeated POSTs whose body cannot be read', async () => {
    const elapsed = await waitDuring(
      'POST',
      () => 'https://app.test/graphql',
      () => undefined,
    );
    expect(elapsed).toBeGreaterThanOrEqual(3000);
  });
});
