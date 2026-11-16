import { describe, expect, it, vi } from 'vitest';
import type { Page as PuppeteerPage } from 'puppeteer-core/internal/puppeteer-core-browser.js';
import {
  applyEmulation,
  describeEmulation,
  hasEmulationSettings,
  NetworkMocker,
  pickMock,
  type NetworkMock,
} from '../page-emulation';
import { formatPerformanceReport, rate, type PerformanceSample } from '../page-performance';

function mock(urlPattern: string, status = 200): NetworkMock {
  return { urlPattern, status, body: '', contentType: 'application/json', abort: false };
}

function fakePage() {
  const handlers: Array<(request: unknown) => void> = [];
  return {
    handlers,
    setRequestInterception: vi.fn(async () => {}),
    on: vi.fn((_event: string, handler: (request: unknown) => void) => handlers.push(handler)),
    off: vi.fn((_event: string, handler: (request: unknown) => void) => {
      handlers.splice(handlers.indexOf(handler), 1);
    }),
    emulateNetworkConditions: vi.fn(async () => {}),
    emulateCPUThrottling: vi.fn(async () => {}),
    emulateMediaFeatures: vi.fn(async () => {}),
  };
}

function fakeRequest(url: string) {
  return {
    url: () => url,
    isInterceptResolutionHandled: () => false,
    continue: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
    respond: vi.fn(async () => {}),
  };
}

describe('pickMock', () => {
  it('returns the newest mock whose pattern the URL contains, case-insensitively', () => {
    const mocks = [mock('/api', 200), mock('/API/users', 500)];
    expect(pickMock(mocks, 'https://a.test/api/users/1')?.status).toBe(500);
    expect(pickMock(mocks, 'https://a.test/api/orders')?.status).toBe(200);
    expect(pickMock(mocks, 'https://a.test/home')).toBeNull();
  });
});

describe('NetworkMocker', () => {
  it('answers matching requests, lets the rest through and turns interception off on clear', async () => {
    const page = fakePage();
    const mocker = new NetworkMocker();
    await mocker.add(page as unknown as PuppeteerPage, mock('/api', 503));
    await mocker.add(page as unknown as PuppeteerPage, { ...mock('/down'), abort: true });
    expect(page.setRequestInterception).toHaveBeenCalledTimes(1);
    expect(mocker.count).toBe(2);

    const api = fakeRequest('https://a.test/api/x');
    const down = fakeRequest('https://a.test/down');
    const other = fakeRequest('https://a.test/page');
    for (const request of [api, down, other]) page.handlers[0](request);
    expect(api.respond).toHaveBeenCalledWith({ status: 503, contentType: 'application/json', body: '' });
    expect(down.abort).toHaveBeenCalledWith('failed');
    expect(other.continue).toHaveBeenCalled();

    await mocker.clear();
    expect(page.setRequestInterception).toHaveBeenLastCalledWith(false);
    expect(page.handlers).toHaveLength(0);
    expect(mocker.count).toBe(0);
  });
});

describe('emulation', () => {
  it('applies only the given settings', async () => {
    const page = fakePage();
    await applyEmulation(page as unknown as PuppeteerPage, { network: 'offline', cpuSlowdown: 4 });
    expect(page.emulateNetworkConditions).toHaveBeenCalledWith({ offline: true });
    expect(page.emulateCPUThrottling).toHaveBeenCalledWith(4);
    expect(page.emulateMediaFeatures).not.toHaveBeenCalled();
  });

  it('sends both media features together', async () => {
    const page = fakePage();
    await applyEmulation(page as unknown as PuppeteerPage, { colorScheme: 'dark' });
    expect(page.emulateMediaFeatures).toHaveBeenCalledWith([
      { name: 'prefers-color-scheme', value: 'dark' },
      { name: 'prefers-reduced-motion', value: '' },
    ]);
  });

  it('detects empty input and describes what is applied', () => {
    expect(hasEmulationSettings({ network: null, cpuSlowdown: undefined })).toBe(false);
    expect(describeEmulation({ network: 'slow_3g', cpuSlowdown: 4 })).toBe('network slow_3g, cpu 4x slower');
  });
});

describe('performance report', () => {
  it('rates values at the web.dev thresholds', () => {
    expect(rate('lcp', 2500)).toBe('good');
    expect(rate('lcp', 2501)).toBe('needs improvement');
    expect(rate('lcp', 4001)).toBe('poor');
    expect(rate('cls', 0.1)).toBe('good');
    expect(rate('cls', 0.3)).toBe('poor');
  });

  it('formats observed and missing metrics', () => {
    const sample: PerformanceSample = {
      url: 'https://a.test/',
      ttfb: 120,
      fcp: 900,
      lcp: 4200,
      cls: 0.05,
      inp: null,
      domContentLoaded: 1500,
      load: 2100,
      resourceCount: 12,
      transferBytes: 2 * 1024 * 1024,
      slowestResources: [{ name: 'https://a.test/big.js', durationMs: 1300 }],
      jsHeapUsedBytes: 5 * 1024 * 1024,
      domNodes: 800,
    };
    const text = formatPerformanceReport(sample);
    expect(text).toContain('LCP: 4.20 s (poor)');
    expect(text).toContain('CLS: 0.050 (good)');
    expect(text).toContain('INP (approx., needs interactions): not observed');
    expect(text).toContain('Resources: 12, transferred 2.0 MB');
    expect(text).toContain('1.30 s https://a.test/big.js');
    expect(text).toContain('DOM nodes: 800');
  });
});
