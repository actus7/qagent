import { ActionResult, type AgentContext } from '@src/background/agent/types';
import { t } from '@extension/i18n';
import type { z } from 'zod';
import { Actors, ExecutionState } from '../event/types';
import { wrapUntrustedContent } from '../messages/utils';
import { Action } from './action';
import { actionErrorResult, clipText } from './shared';
import { webFetchActionSchema } from './schemas';

// ponytail: a plain fetch of the whole body, cut afterwards. Add a streamed read if large downloads matter.
const WEB_FETCH_TIMEOUT_MS = 20_000;

const HTML_ENTITIES: Array<[RegExp, string]> = [
  [/&nbsp;/g, ' '],
  [/&lt;/g, '<'],
  [/&gt;/g, '>'],
  [/&quot;/g, '"'],
  [/&#39;/g, "'"],
  // Last, so "&amp;lt;" decodes once to "&lt;" and not to "<".
  [/&amp;/g, '&'],
];

/** Readable text from HTML with a simple strip: no DOM, so scripts and styles are dropped by pattern. */
export function htmlToText(html: string): string {
  const withoutBlocks = html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?(p|div|li|tr|h[1-6]|section|article|header|footer|br)\b[^>]*>/gi, '\n');
  // Tags go before entities: a decoded "&lt;" must stay text, not become a tag to strip.
  const untagged = withoutBlocks.replace(/<[^>]+>/g, ' ');
  const decoded = HTML_ENTITIES.reduce((text, [pattern, value]) => text.replace(pattern, value), untagged);
  return decoded
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Converts a response body to the requested format; invalid JSON throws. */
export function formatFetchedBody(body: string, contentType: string, format: 'text' | 'html' | 'json'): string {
  if (format === 'json') return JSON.stringify(JSON.parse(body), null, 2);
  if (format === 'text' && contentType.includes('html')) return htmlToText(body);
  return body;
}

const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Hosts the agent must not reach: the user's machine and LAN, where a model-chosen URL could hit local services.
 * Pure string checks on the parsed URL. There is no DNS lookup in the service worker, so a public-looking name that
 * resolves to a private address is not caught here: that is the known ceiling of this check.
 */
function isBlockedHost(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  // WHATWG URL parsing already turns odd IPv4 forms (0x7f.1, 2130706433) into dotted decimal.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return (
      a === 0 || // 0.0.0.0/8, "this network"
      a === 10 || // 10/8
      a === 127 || // loopback
      (a === 169 && b === 254) || // link-local
      (a === 172 && b >= 16 && b <= 31) || // 172.16/12
      (a === 192 && b === 168) // 192.168/16
    );
  }
  // IPv6 hosts arrive bracketed; the check runs on the bare address.
  if (host.includes(':')) {
    // "::" prefix covers ::, ::1, IPv4-compatible and IPv4-mapped (::ffff:a.b.c.d) addresses.
    if (host.startsWith('::')) return true;
    // fc00::/7 unique local, fe80::/10 link-local.
    return /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
  }
  return false;
}

/** Why a URL must not be fetched, or null when it may be. Only http and https reach the network. */
export function fetchBlockReason(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return 'invalid URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `scheme ${url.protocol} is not allowed`;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return isBlockedHost(host) ? 'private or local address is not allowed' : null;
}

/**
 * Fetches with every hop checked: each Location is re-validated before it is requested. A redirect whose Location
 * the browser hides (opaqueredirect) cannot be checked, so it fails closed rather than being followed blind.
 */
async function fetchChecked(url: string, signal: AbortSignal): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const reason = fetchBlockReason(current);
    if (reason) throw new Error(`blocked: ${reason}`);
    const response = await fetch(current, { redirect: 'manual', signal });
    if (response.type === 'opaqueredirect') throw new Error('blocked: redirect target cannot be inspected');
    const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('Location') : null;
    if (!location) return response;
    current = new URL(location, current).toString();
  }
  throw new Error('too many redirects');
}

export function createWebFetchAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof webFetchActionSchema.schema>) => {
    const intent = input.intent || t('act_webFetch_start', [input.url]);
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, intent);
    const failure = (reason: string) => {
      const msg = t('act_webFetch_fail', [input.url]);
      return actionErrorResult(context, msg, `${msg}: ${reason}`);
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEB_FETCH_TIMEOUT_MS);
    try {
      const response = await fetchChecked(input.url, controller.signal);
      if (!response.ok) return failure(`HTTP ${response.status}`);
      const body = await response.text();
      const content = formatFetchedBody(body, response.headers.get('Content-Type') ?? '', input.format);
      const msg = t('act_webFetch_ok', [input.url]);
      context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, msg);
      // Fetched pages are untrusted content, like the page state.
      return new ActionResult({
        extractedContent: `${msg}\n${wrapUntrustedContent(clipText(content, input.maxLength))}`,
        includeInMemory: true,
      });
    } catch (error) {
      const reason = controller.signal.aborted
        ? 'timed out'
        : error instanceof SyntaxError
          ? 'response is not valid JSON'
          : error instanceof Error
            ? error.message
            : String(error);
      return failure(reason);
    } finally {
      clearTimeout(timer);
    }
  }, webFetchActionSchema);
}
