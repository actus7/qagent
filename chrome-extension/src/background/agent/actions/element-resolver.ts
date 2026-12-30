import { t } from '@extension/i18n';
import type { AgentContext } from '@src/background/agent/types';
import type { BrowserPageLike } from '../../browser/types';
import { _getParentBranchPath } from '../../browser/dom/history/service';
import { serializeAttributes } from '../../browser/dom/hash';
import { DOMElementNode, DOMTextNode, type DOMBaseNode } from '../../browser/dom/views';
import { parseSelectorIndex } from '../../browser/page-state';

export type ResolvedSelector = { selector: string; node: DOMElementNode | null } | { error: string };

const branchPathOf = (node: DOMElementNode) => _getParentBranchPath(node).join('/');
const textOf = (node: DOMElementNode) => node.getAllTextTillNextClickableElement();
// Counters, clocks and prices tick between two reads without the element becoming another one
const withoutNumbers = (text: string) => text.replace(/\d+/g, '#');

// State a click or a keystroke changes on the same element: focus classes, the typed value, a submit button enabled.
const STATE_ATTRIBUTE = /^(class|style|value|checked|disabled|open|tabindex|data-state|aria-(?!label).*)$/;
const VALUE_IS_IDENTITY = /^(radio|checkbox|button|submit)$/i;

function identityAttributes(attributes: Record<string, string>): string {
  const kept = Object.entries(attributes).filter(
    ([name]) => !STATE_ATTRIBUTE.test(name) || (name === 'value' && VALUE_IS_IDENTITY.test(attributes.type ?? '')),
  );
  return serializeAttributes(Object.fromEntries(kept));
}

function matchBy(
  attributesOf: (attributes: Record<string, string>) => string,
  target: DOMElementNode,
  candidates: DOMElementNode[],
  seen: DOMElementNode[],
): DOMElementNode | null {
  const attributes = attributesOf(target.attributes);
  const text = textOf(target);
  const lookalikes = candidates.filter(node => attributesOf(node.attributes) === attributes);
  const sameText = lookalikes.filter(node => textOf(node) === text);
  const seenSameText = seen.filter(node => attributesOf(node.attributes) === attributes && textOf(node) === text);
  if (seenSameText.length === 1 && sameText.length === 1) return sameText[0];

  const inPlace = lookalikes.find(node => node.xpath === target.xpath);
  if (!inPlace || candidates.length !== seen.length) return null;
  const isSame =
    sameText.length > 0 ? textOf(inPlace) === text : withoutNumbers(textOf(inPlace)) === withoutNumbers(text);
  return isSame ? inPlace : null;
}

const fullTextOf = (node: DOMBaseNode): string => {
  if (node instanceof DOMTextNode) return node.text;
  return node instanceof DOMElementNode ? node.children.map(fullTextOf).join('\n').trim() : '';
};

function ancestorAt(node: DOMElementNode, level: number): DOMElementNode | null {
  let current: DOMElementNode | null = node;
  for (let i = 0; i < level && current; i += 1) current = current.parent;
  return current;
}

/**
 * Whether `match` sits in the same row as `target` did. Only asked when the page had more elements like the target,
 * as the "Delete" button of every row: then the row says which one it is. The row is the closest ancestor whose text
 * tells the target from the others or, when nothing does, the container they share.
 */
function isInSameRow(target: DOMElementNode, match: DOMElementNode, seen: DOMElementNode[]): boolean {
  const kindOf = (node: DOMElementNode) => `${identityAttributes(node.attributes)}|${withoutNumbers(textOf(node))}`;
  const kind = kindOf(target);
  const others = seen.filter(node => node !== target && kindOf(node) === kind);
  if (others.length === 0) return true;
  for (let level = 0; ; level += 1) {
    const row = ancestorAt(target, level);
    if (!row) return true;
    const text = fullTextOf(row);
    const isTold = others.every(other => {
      const otherRow = ancestorAt(other, level);
      return otherRow === row || !otherRow || fullTextOf(otherRow) !== text;
    });
    if (!isTold) continue;
    const matchRow = ancestorAt(match, level);
    return matchRow !== null && fullTextOf(matchRow) === text;
  }
}

/**
 * Finds `target` (an element of `seen`, the page the model read) in a newer scan of the page, or returns null rather
 * than guess. A sibling inserted above takes over the old xpath, so the xpath alone proves nothing:
 * - when a single element has these attributes and this text in both scans, it is that one, wherever it moved;
 * - otherwise the element at the same xpath is accepted only when the page has as many elements at that depth as
 *   before and its text is the same, or differs only in numbers while nothing else has the old text.
 * All attributes are compared first, then only those that a click or typing does not change.
 * When the page had several elements like it, the text of its row must be the same too: a list that changed page keeps
 * the same buttons in the same places. Rows with the same text cannot be told apart if they swap.
 */
export function matchElement(
  target: DOMElementNode,
  candidates: Iterable<DOMElementNode>,
  seen: Iterable<DOMElementNode>,
): DOMElementNode | null {
  const branchPath = branchPathOf(target);
  const atSameDepth = (nodes: Iterable<DOMElementNode>) => [...nodes].filter(node => branchPathOf(node) === branchPath);
  const now = atSameDepth(candidates);
  const before = atSameDepth(seen);
  const match = matchBy(serializeAttributes, target, now, before) ?? matchBy(identityAttributes, target, now, before);
  return match && isInSameRow(target, match, before) ? match : null;
}

/**
 * Maps an index selector the model wrote (`@e12`, `[12]`) to the same element in the page as it is now.
 * Indexes are document-order counters rebuilt on every scan, so after a banner or toast appears `[12]`
 * can point at another element. The index is looked up in the state the model saw (context.actionState)
 * and that element is found again in the latest scan, which the navigator usually just made; only when
 * no newer scan exists, or the seen state is marked stale (an MCP client may act long after its snapshot), is the
 * page read again. An index that is not in the seen state is refused. Other selectors pass through unchanged.
 */
export async function resolveActionSelector(
  context: AgentContext,
  page: BrowserPageLike,
  selector: string,
): Promise<ResolvedSelector> {
  const index = parseSelectorIndex(selector);
  if (index === null) return { selector, node: null };
  const notInSnapshot = { error: t('act_errors_elementNotExist', [index.toString()]) };

  const seenState = context.actionState;
  const modelMap = seenState?.selectorMap;
  const modelNode = modelMap?.get(index);
  if (modelMap && !modelNode) return notInSnapshot;

  const cached = page.getCachedState();
  const hasNewerScan = cached && modelMap && !seenState.stale && cached.selectorMap !== modelMap;
  // Only the element is looked up again, so the read does not wait for the page to settle
  const current = hasNewerScan ? cached : await page.getState(false, false, false);
  const node = current.selectorMap.get(index);
  if (!modelMap || !modelNode) return node ? { selector, node } : notInSnapshot;
  if (node === modelNode) return { selector, node };

  const match = matchElement(modelNode, current.selectorMap.values(), modelMap.values());
  if (!match || match.highlightIndex == null) {
    return { error: t('act_errors_elementChanged', [index.toString()]) };
  }
  return { selector: `@e${match.highlightIndex}`, node: match };
}

export type ResolvedIndex = { index: number; node: DOMElementNode } | { error: string };

/** resolveActionSelector for an element index: the index in the current scan, or why it cannot be used. */
export async function resolveActionIndex(
  context: AgentContext,
  page: BrowserPageLike,
  index: number,
): Promise<ResolvedIndex> {
  const resolved = await resolveActionSelector(context, page, `@e${index}`);
  if ('error' in resolved) return resolved;
  if (!resolved.node || resolved.node.highlightIndex == null) {
    return { error: t('act_errors_elementNotExist', [index.toString()]) };
  }
  return { index: resolved.node.highlightIndex, node: resolved.node };
}
