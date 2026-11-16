import type { HTTPRequest, Page as PuppeteerPage } from 'puppeteer-core/internal/puppeteer-core-browser.js';

export type NetworkPreset = 'offline' | 'slow_3g' | 'fast_3g' | 'slow_4g' | 'fast_4g' | 'none';
export type ColorSchemePreference = 'light' | 'dark' | 'none';

export interface EmulationSettings {
  network?: NetworkPreset | null;
  cpuSlowdown?: number | null;
  colorScheme?: ColorSchemePreference | null;
  reducedMotion?: boolean | null;
}

// Same figures as Chrome DevTools' throttling presets (bytes/s, ms). Kept here so the browser bundle needs no cdp import.
const NETWORK_PRESETS: Record<Exclude<NetworkPreset, 'offline' | 'none'>, Record<string, number>> = {
  slow_3g: { download: ((500 * 1000) / 8) * 0.8, upload: ((500 * 1000) / 8) * 0.8, latency: 2000 },
  fast_3g: { download: ((1.6 * 1000 * 1000) / 8) * 0.9, upload: ((750 * 1000) / 8) * 0.9, latency: 562.5 },
  slow_4g: { download: ((1.6 * 1000 * 1000) / 8) * 0.9, upload: ((750 * 1000) / 8) * 0.9, latency: 562.5 },
  fast_4g: { download: ((9 * 1000 * 1000) / 8) * 0.9, upload: ((1.5 * 1000 * 1000) / 8) * 0.9, latency: 165 },
};

export function hasEmulationSettings(settings: EmulationSettings): boolean {
  return (
    settings.network != null ||
    settings.cpuSlowdown != null ||
    settings.colorScheme != null ||
    settings.reducedMotion != null
  );
}

/** Human-readable list of what was applied, e.g. "network slow_3g, cpu 4x slower". */
export function describeEmulation(settings: EmulationSettings): string {
  const parts: string[] = [];
  if (settings.network != null) parts.push(`network ${settings.network}`);
  if (settings.cpuSlowdown != null) parts.push(`cpu ${settings.cpuSlowdown}x slower`);
  if (settings.colorScheme != null) parts.push(`color scheme ${settings.colorScheme}`);
  if (settings.reducedMotion != null) parts.push(`reduced motion ${settings.reducedMotion ? 'on' : 'off'}`);
  return parts.join(', ');
}

/** Applies only the settings that are given; the others keep their current value. */
export async function applyEmulation(page: PuppeteerPage, settings: EmulationSettings): Promise<void> {
  if (settings.network != null) {
    const network = settings.network;
    if (network === 'none') await page.emulateNetworkConditions(null);
    else if (network === 'offline') await page.emulateNetworkConditions({ offline: true });
    else await page.emulateNetworkConditions(NETWORK_PRESETS[network]);
  }
  if (settings.cpuSlowdown != null) {
    await page.emulateCPUThrottling(settings.cpuSlowdown <= 1 ? null : settings.cpuSlowdown);
  }
  // emulateMediaFeatures replaces the whole list, so both features are always sent; a null value clears that one.
  if (settings.colorScheme != null || settings.reducedMotion != null) {
    await page.emulateMediaFeatures([
      {
        name: 'prefers-color-scheme',
        value: settings.colorScheme && settings.colorScheme !== 'none' ? settings.colorScheme : '',
      },
      { name: 'prefers-reduced-motion', value: settings.reducedMotion ? 'reduce' : '' },
    ]);
  }
}

export async function clearEmulation(page: PuppeteerPage): Promise<void> {
  await page.emulateNetworkConditions(null);
  await page.emulateCPUThrottling(null);
  await page.emulateMediaFeatures([]);
}

export interface NetworkMock {
  /** Case-insensitive substring of the request URL. */
  urlPattern: string;
  status: number;
  body: string;
  contentType: string;
  abort: boolean;
}

/** The most recently added mock whose pattern the URL contains, or null. */
export function pickMock(mocks: readonly NetworkMock[], url: string): NetworkMock | null {
  const lowerUrl = url.toLowerCase();
  for (let i = mocks.length - 1; i >= 0; i--) {
    if (lowerUrl.includes(mocks[i].urlPattern.toLowerCase())) return mocks[i];
  }
  return null;
}

/**
 * Answers matching requests of one page with canned responses. Request interception is on only while at least
 * one mock exists, because it disables the HTTP cache for the whole page.
 */
export class NetworkMocker {
  private mocks: NetworkMock[] = [];
  private page: PuppeteerPage | null = null;

  private readonly onRequest = (request: HTTPRequest) => {
    // Another handler may already have settled the request.
    if (request.isInterceptResolutionHandled()) return;
    const mock = pickMock(this.mocks, request.url());
    const settle = !mock
      ? request.continue()
      : mock.abort
        ? request.abort('failed')
        : request.respond({ status: mock.status, contentType: mock.contentType, body: mock.body });
    settle.catch(() => {
      // The request can be gone (navigation, tab closed) before it is settled; nothing is left to answer.
    });
  };

  get count(): number {
    return this.mocks.length;
  }

  async add(page: PuppeteerPage, mock: NetworkMock): Promise<void> {
    if (this.page !== page) await this.clear();
    if (!this.page) {
      await page.setRequestInterception(true);
      page.on('request', this.onRequest);
      this.page = page;
    }
    this.mocks = [...this.mocks, mock];
  }

  async clear(): Promise<void> {
    const page = this.page;
    this.mocks = [];
    this.page = null;
    if (!page) return;
    page.off('request', this.onRequest);
    await page.setRequestInterception(false);
  }
}
