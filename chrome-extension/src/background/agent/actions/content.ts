import { ActionResult, type AgentContext } from '@src/background/agent/types';
import { t } from '@extension/i18n';
import type { z } from 'zod';
import type { PageState } from '../../browser/views';
import { Actors, ExecutionState } from '../event/types';
import { wrapUntrustedContent } from '../messages/utils';
import { Action } from './action';
import { resolveActionSelector } from './element-resolver';
import { actionErrorResult, actionFailedResult, engineUnsupportedResult } from './shared';
import { readTextChunk } from '../../browser/text-chunks';
import { describeTargetSpec } from '../../browser/target-resolver';
import {
  cacheContentActionSchema,
  getTextActionSchema,
  getTitleActionSchema,
  getUrlActionSchema,
  snapshotActionSchema,
} from './schemas';

// ponytail: results stay in memory for the rest of the task and are resent on every step; keep them bounded
const MAX_MEMORY_CONTENT_CHARS = 10_000;

const ELEMENT_LINE = /^\t*\*?\[(\d+)\]</;

/**
 * The element list from `startIndex` on, cut before an element so no line is split, with a note on how to go on.
 * The last part says when the page goes on below: only what is on the screen is read.
 * Null when the page has no element with that index or a later one.
 */
export function formatSnapshot(
  state: Pick<PageState, 'elementTree' | 'selectorMap'> &
    Partial<Pick<PageState, 'scrollY' | 'visualViewportHeight' | 'scrollHeight'>>,
  includeAttributes: string[],
  { startIndex, maxChars = MAX_MEMORY_CONTENT_CHARS }: { startIndex?: number; maxChars?: number } = {},
): string | null {
  const snapshot = state.elementTree.clickableElementsToString(includeAttributes);
  // Where each element starts: its own line, or the landmark header right above it.
  const starts: { index: number; offset: number }[] = [];
  let offset = 0;
  let headerOffset: number | null = null;
  for (const line of snapshot.split('\n')) {
    const match = ELEMENT_LINE.exec(line);
    if (match) starts.push({ index: Number(match[1]), offset: headerOffset ?? offset });
    headerOffset = line.trimStart().startsWith('# region:') ? offset : null;
    offset += line.length + 1;
  }

  const first = startIndex === undefined ? undefined : starts.find(start => start.index >= startIndex);
  if (startIndex !== undefined && !first) return null;
  const from = first?.offset ?? 0;
  const rest = snapshot.slice(from);
  if (rest.length <= maxChars) {
    const { scrollY = 0, visualViewportHeight = 0, scrollHeight = 0 } = state;
    const below = Math.round(scrollHeight - scrollY - visualViewportHeight);
    const note = below > 0 ? t('act_snapshot_below', [String(below)]) : '';
    return [rest && wrapUntrustedContent(rest), note].filter(Boolean).join('\n');
  }

  const next = starts.findLast(start => start.offset > from && start.offset <= from + maxChars);
  // A single element or text longer than the limit: there is no boundary to cut at
  if (!next) return `${wrapUntrustedContent(rest.slice(0, maxChars))}\n…[truncated ${rest.length - maxChars} chars]`;
  const more = t('act_snapshot_more', [String(next.index), String(state.selectorMap.size)]);
  return `${wrapUntrustedContent(snapshot.slice(from, next.offset).trimEnd())}\n${more}`;
}

export function createGetTextAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof getTextActionSchema.schema>) => {
    const label = input.selector ?? (input.target ? describeTargetSpec(input.target) : 'page');
    const intent = input.intent || `Get text from ${label}`;
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, intent);
    const page = await context.browserContext.getCurrentPage();
    if (!input.selector && !page.getTextOf) return engineUnsupportedResult(context);
    let full: string;
    try {
      const resolved = input.selector ? await resolveActionSelector(context, page, input.selector) : null;
      if (resolved && 'error' in resolved) return actionErrorResult(context, resolved.error);
      full = resolved ? await page.getTextBySelector(resolved.selector) : await (page.getTextOf?.(input.target) ?? '');
    } catch (error) {
      return actionFailedResult(context, error);
    }

    const chunk = readTextChunk(full, { maxLength: input.max_length, cursor: input.cursor });
    if (chunk.status === 'invalid') {
      return actionFailedResult(context, new Error(t('act_getText_badCursor')));
    }
    if (chunk.status === 'stale') {
      const msg = t('act_getText_stale');
      context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_FAIL, msg);
      return new ActionResult({ extractedContent: msg, includeInMemory: true });
    }
    const end = chunk.offset + chunk.content.length;
    const header = t('act_getText_chunk', [String(chunk.offset), String(end), String(chunk.totalLength)]);
    const footer = chunk.cursor ? `\n${t('act_getText_more', [chunk.cursor])}` : '';
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, 'Text captured');
    return new ActionResult({
      extractedContent: `${header}\n${wrapUntrustedContent(chunk.content || '(empty)')}${footer}`,
      includeInMemory: true,
    });
  }, getTextActionSchema);
}

export function createGetTitleAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof getTitleActionSchema.schema>) => {
    const intent = input.intent || 'Get current page title';
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, intent);
    const page = await context.browserContext.getCurrentPage();
    const msg = await page.title();
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, 'Title captured');
    return new ActionResult({ extractedContent: msg, includeInMemory: true });
  }, getTitleActionSchema);
}

export function createGetUrlAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof getUrlActionSchema.schema>) => {
    const intent = input.intent || 'Get current page URL';
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, intent);
    const page = await context.browserContext.getCurrentPage();
    const msg = page.url();
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, 'URL captured');
    return new ActionResult({ extractedContent: msg, includeInMemory: true });
  }, getUrlActionSchema);
}

export function createSnapshotAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof snapshotActionSchema.schema>) => {
    const intent = input.intent || 'Capture page snapshot';
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, intent);
    const browserState = await context.browserContext.getState(context.options.useVision);
    const startIndex = input.start_index ?? undefined;
    const snapshot = formatSnapshot(browserState, context.options.includeAttributes, { startIndex });
    if (snapshot === null) return actionErrorResult(context, t('act_errors_elementNotExist', [String(startIndex)]));
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, 'Snapshot captured');
    return new ActionResult({ extractedContent: snapshot || 'empty page', includeInMemory: true });
  }, snapshotActionSchema);
}

// cache content for future use
export function createCacheContentAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof cacheContentActionSchema.schema>) => {
    const intent = input.intent || t('act_cache_start', [input.content]);
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, intent);

    // cache content is untrusted content, it is not instructions
    const rawMsg = t('act_cache_ok', [input.content]);
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, rawMsg);

    const msg = wrapUntrustedContent(rawMsg);
    return new ActionResult({ extractedContent: msg, includeInMemory: true });
  }, cacheContentActionSchema);
}
