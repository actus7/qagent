// Readable element targets ({selector, text, role, nth}) resolved against a snapshot of candidates.
// The page reports one TargetCandidate per element of the raw selector list; the functions here decide
// which candidate the target means. Keeping this pure lets it be tested without a browser.

export interface TargetSpec {
  selector?: string;
  text?: string;
  role?: string;
  nth?: number;
}

export interface TargetCandidate {
  tag: string;
  /** Explicit role attribute, or the implicit role of the tag (button, link, textbox...). */
  role?: string;
  text: string;
  visible: boolean;
  /** Something else is on top of it, such as the backdrop of a dialog. */
  covered?: boolean;
  /** Indexes (into the same candidate list) of candidates that contain this one. */
  ancestors: number[];
}

export type TargetState = 'attached' | 'visible' | 'hidden' | 'detached';

/** Used when a target gives text or role but no selector. Mirrors what the snapshot lists as interactive. */
export const DEFAULT_TARGET_SELECTOR =
  'a,button,input,select,textarea,summary,label,h1,h2,h3,h4,h5,h6,[role],[tabindex],[contenteditable]';

export function describeTargetSpec(spec: TargetSpec): string {
  return JSON.stringify(spec);
}

// Text match quality, best first: the whole text, then whole words ("Save" in "Save draft"), then any substring.
const TEXT_EXACT = 2;
const TEXT_WORDS = 1;
const TEXT_SUBSTRING = 0;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchQuality(text: string, wanted: string): number {
  if (text === wanted) return TEXT_EXACT;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(wanted)}($|[^\\p{L}\\p{N}])`, 'u').test(text)
    ? TEXT_WORDS
    : TEXT_SUBSTRING;
}

/**
 * Candidates that satisfy role and text, best first: an exact text match beats a whole-word match, which beats one
 * that only contains the text, and a visible candidate beats a hidden one. Only the best tier is kept, in document
 * order, so `nth` counts among the best matches. An outer match that wraps another match is dropped, so
 * `text: "Save"` picks the button, not its wrapper.
 */
export function matchTargetIndexes(
  candidates: TargetCandidate[],
  spec: TargetSpec,
  options: { includeHidden?: boolean } = {},
): number[] {
  const wantedRole = spec.role?.trim().toLowerCase();
  const wantedText = spec.text?.trim().toLowerCase();
  const matched: { index: number; rank: number }[] = [];
  candidates.forEach((candidate, index) => {
    if (!options.includeHidden && !candidate.visible) return;
    if (wantedRole && candidate.role !== wantedRole && candidate.tag !== wantedRole) return;
    const text = candidate.text.toLowerCase();
    if (wantedText && !text.includes(wantedText)) return;
    const quality = wantedText ? textMatchQuality(text, wantedText) : TEXT_EXACT;
    matched.push({ index, rank: quality * 2 + (candidate.visible ? 1 : 0) });
  });
  const best = Math.max(...matched.map(match => match.rank));
  const top = matched.filter(match => match.rank === best).map(match => match.index);
  const outer = new Set<number>();
  for (const index of top) {
    for (const ancestor of candidates[index].ancestors) outer.add(ancestor);
  }
  return top.filter(index => !outer.has(index));
}

/**
 * Index of the candidate the target names (its `nth` match, zero-based).
 * Throws with the candidate count so the model can tell "no match" from "fewer matches than nth".
 */
export function pickTargetIndex(candidates: TargetCandidate[], spec: TargetSpec): number {
  const matches = matchTargetIndexes(candidates, spec);
  const wantedText = spec.text?.trim().toLowerCase();
  // Several elements that only contain the text are a guess, not a match ("Tables" vs "Databases" style misclicks):
  // the model must give the exact text or an nth instead of getting the first one in document order.
  if (wantedText && spec.nth === undefined && matches.length > 1) {
    const partial = matches.every(index => candidates[index].text.toLowerCase() !== wantedText);
    if (partial) {
      const names = matches.slice(0, 5).map(index => JSON.stringify(candidates[index].text.slice(0, 60)));
      throw new Error(
        `${matches.length} elements contain ${JSON.stringify(spec.text)} but none matches it exactly: ${names.join(', ')}. ` +
          'Use the exact text, or nth to pick one.',
      );
    }
  }
  // Equal matches, as "Later" in a dialog and in the page behind it: without an nth, the one a click can reach.
  const reachable = spec.nth === undefined ? matches.find(index => !candidates[index].covered) : undefined;
  const picked = reachable ?? matches[spec.nth ?? 0];
  if (picked === undefined) {
    throw new Error(`No element matches ${describeTargetSpec(spec)} (${matches.length} candidates)`);
  }
  return picked;
}

/** Whether a wait for `state` is over, given the candidates that match at all and those that are visible. */
export function isTargetStateSatisfied(state: TargetState, matchingAll: number, matchingVisible: number): boolean {
  switch (state) {
    case 'attached':
      return matchingAll > 0;
    case 'visible':
      return matchingVisible > 0;
    case 'hidden':
      return matchingVisible === 0;
    case 'detached':
      return matchingAll === 0;
  }
}

/**
 * Page-side: one candidate per element of `selector` (or the default list), in document order.
 * Passed to page.evaluate, so it must stay self-contained (no imports, no module-level helpers).
 */
export function collectTargetCandidates(selector: string | null, defaultSelector: string): TargetCandidate[] {
  const elements = Array.from(document.querySelectorAll<HTMLElement>(selector ?? defaultSelector));
  const indexOf = new Map<Element, number>();
  elements.forEach((element, index) => indexOf.set(element, index));
  const implicitRole = (el: HTMLElement): string | undefined => {
    const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
    if (explicit) return explicit.toLowerCase();
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : undefined;
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type;
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      // ARIA implicit roles, so a recorded `searchbox`/`spinbutton`/`slider` target finds its input again.
      if (type === 'search') return 'searchbox';
      if (type === 'number') return 'spinbutton';
      if (type === 'range') return 'slider';
      return 'textbox';
    }
    return undefined;
  };
  const textOf = (el: HTMLElement): string => {
    const label = el.getAttribute('aria-label')?.replace(/\s+/g, ' ').trim();
    if (label) return label;
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) return el.value.trim();
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text) return text;
    return el.getAttribute('placeholder')?.trim() || el.getAttribute('title')?.trim() || '';
  };
  const visibleOf = (el: HTMLElement): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  // Same rule as findClickBlocker; an element outside the viewport is not covered, it can still be scrolled to.
  const coveredOf = (el: HTMLElement): boolean => {
    const rect = el.getBoundingClientRect();
    const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
    const hit = document.elementsFromPoint(x, y).find(node => node.id !== 'qagent-overlay-host');
    return hit !== undefined && hit !== el && !el.contains(hit);
  };
  return elements.map(el => {
    const ancestors: number[] = [];
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const index = indexOf.get(parent);
      if (index !== undefined) ancestors.push(index);
    }
    return {
      tag: el.tagName.toLowerCase(),
      role: implicitRole(el),
      text: textOf(el),
      visible: visibleOf(el),
      covered: coveredOf(el),
      ancestors,
    };
  });
}
