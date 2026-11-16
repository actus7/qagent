/** Lab performance numbers read from the page's Performance APIs. Times are milliseconds; null when not observed. */
export interface PerformanceSample {
  url: string;
  ttfb: number | null;
  fcp: number | null;
  lcp: number | null;
  cls: number | null;
  inp: number | null;
  domContentLoaded: number | null;
  load: number | null;
  resourceCount: number;
  transferBytes: number;
  slowestResources: Array<{ name: string; durationMs: number }>;
  jsHeapUsedBytes?: number | null;
  domNodes?: number | null;
}

type Rating = 'good' | 'needs improvement' | 'poor';

// web.dev Core Web Vitals thresholds: [good up to, poor above].
const THRESHOLDS = {
  lcp: [2500, 4000],
  fcp: [1800, 3000],
  ttfb: [800, 1800],
  inp: [200, 500],
  cls: [0.1, 0.25],
} as const;

const OBSERVE_WAIT_MS = 300;
const SLOWEST_RESOURCE_COUNT = 5;

export function rate(metric: keyof typeof THRESHOLDS, value: number): Rating {
  const [good, poor] = THRESHOLDS[metric];
  if (value <= good) return 'good';
  if (value <= poor) return 'needs improvement';
  return 'poor';
}

function formatMs(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function vitalLine(label: string, metric: keyof typeof THRESHOLDS, value: number | null): string {
  if (value === null) return `${label}: not observed`;
  const shown = metric === 'cls' ? value.toFixed(3) : formatMs(value);
  return `${label}: ${shown} (${rate(metric, value)})`;
}

export function formatPerformanceReport(sample: PerformanceSample): string {
  const lines = [
    `Performance of ${sample.url}`,
    vitalLine('LCP', 'lcp', sample.lcp),
    vitalLine('CLS', 'cls', sample.cls),
    vitalLine('INP (approx., needs interactions)', 'inp', sample.inp),
    vitalLine('FCP', 'fcp', sample.fcp),
    vitalLine('TTFB', 'ttfb', sample.ttfb),
    `DOMContentLoaded: ${sample.domContentLoaded === null ? '-' : formatMs(sample.domContentLoaded)}, load: ${
      sample.load === null ? '-' : formatMs(sample.load)
    }`,
    `Resources: ${sample.resourceCount}, transferred ${formatBytes(sample.transferBytes)}`,
  ];
  if (sample.jsHeapUsedBytes != null) lines.push(`JS heap used: ${formatBytes(sample.jsHeapUsedBytes)}`);
  if (sample.domNodes != null) lines.push(`DOM nodes: ${sample.domNodes}`);
  if (sample.slowestResources.length > 0) {
    lines.push('Slowest resources:');
    for (const resource of sample.slowestResources) lines.push(`  ${formatMs(resource.durationMs)} ${resource.name}`);
  }
  lines.push('Lab numbers from this tab only; LCP, CLS and INP need the page to have rendered and been used.');
  return lines.join('\n');
}

/** Runs in the page. Buffered observers return entries that happened before the call. */
export function collectPerformanceInPage(waitMs: number, slowestCount: number): Promise<PerformanceSample> {
  const observe = (type: string): Promise<PerformanceEntry[]> =>
    new Promise(resolve => {
      const entries: PerformanceEntry[] = [];
      try {
        const observer = new PerformanceObserver(list => entries.push(...list.getEntries()));
        observer.observe({ type, buffered: true } as PerformanceObserverInit);
        setTimeout(() => {
          observer.disconnect();
          resolve(entries);
        }, waitMs);
      } catch {
        resolve(entries);
      }
    });

  return Promise.all([observe('largest-contentful-paint'), observe('layout-shift'), observe('event')]).then(
    ([lcpEntries, shiftEntries, eventEntries]) => {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const fcpEntry = performance.getEntriesByName('first-contentful-paint')[0];
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      const lastLcp = lcpEntries[lcpEntries.length - 1];
      const shifts = shiftEntries as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>;
      return {
        url: location.href,
        ttfb: nav ? nav.responseStart : null,
        fcp: fcpEntry ? fcpEntry.startTime : null,
        lcp: lastLcp ? lastLcp.startTime : null,
        cls: shifts.length > 0 ? shifts.filter(s => !s.hadRecentInput).reduce((sum, s) => sum + s.value, 0) : null,
        inp: eventEntries.length > 0 ? Math.max(...eventEntries.map(e => e.duration)) : null,
        domContentLoaded: nav && nav.domContentLoadedEventEnd > 0 ? nav.domContentLoadedEventEnd : null,
        load: nav && nav.loadEventEnd > 0 ? nav.loadEventEnd : null,
        resourceCount: resources.length,
        transferBytes: resources.reduce((sum, r) => sum + (r.transferSize || 0), 0),
        slowestResources: [...resources]
          .sort((a, b) => b.duration - a.duration)
          .slice(0, slowestCount)
          .map(r => ({ name: r.name.split('?')[0].slice(0, 200), durationMs: r.duration })),
      };
    },
  );
}

export { OBSERVE_WAIT_MS, SLOWEST_RESOURCE_COUNT };
