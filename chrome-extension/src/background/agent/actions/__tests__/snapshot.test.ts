import { describe, expect, it, vi } from 'vitest';
import { DOMElementNode, DOMTextNode } from '../../../browser/dom/views';
import { formatSnapshot } from '../content';

vi.mock('@extension/i18n', () => ({ t: (key: string, args: string[] = []) => [key, ...args].join(' ') }));

function pageOf(elements: { tag?: string; text: string; attributes?: Record<string, string> }[]) {
  const root = new DOMElementNode({ tagName: 'body', xpath: '', attributes: {}, children: [], isVisible: true });
  const selectorMap = new Map<number, DOMElementNode>();
  elements.forEach(({ tag = 'button', text, attributes = {} }, index) => {
    const element = new DOMElementNode({
      tagName: tag,
      xpath: `body/${tag}[${index + 1}]`,
      attributes,
      children: [],
      isVisible: true,
      highlightIndex: index,
      parent: root,
    });
    if (text) element.children.push(new DOMTextNode(text, true, element));
    root.children.push(element);
    selectorMap.set(index, element);
  });
  return { elementTree: root, selectorMap };
}

const indexesIn = (snapshot: string | null) =>
  [...(snapshot ?? '').matchAll(/^\t*\[(\d+)\]</gm)].map(match => +match[1]);

describe('formatSnapshot', () => {
  const page = pageOf(
    [...Array(300).keys()].map(i => ({ text: i === 299 ? 'Save provider' : `Provider number ${i}` })),
  );

  it('cuts between elements and says how to go on, until the last element is shown', () => {
    const seen: number[] = [];
    let part = formatSnapshot(page, []);
    for (let guard = 0; guard < 10; guard++) {
      seen.push(...indexesIn(part));
      const next = /act_snapshot_more (\d+) 300$/.exec(part ?? '')?.[1];
      if (!next) break;
      part = formatSnapshot(page, [], { startIndex: Number(next), maxChars: 4_000 });
    }

    // Every element once, none renumbered.
    expect(seen).toEqual([...Array(300).keys()]);
    expect(part).toContain('Save provider />');
  });

  it('keeps each part within the limit', () => {
    const part = formatSnapshot(page, [], { maxChars: 1_000 });
    const body = /<nano_untrusted_content>\n([\s\S]*)\n<\/nano/.exec(part ?? '')?.[1] ?? '';
    expect(body.length).toBeGreaterThan(800);
    expect(body.length).toBeLessThanOrEqual(1_000);
  });

  it('answers null for an index after the last element', () => {
    expect(formatSnapshot(page, [], { startIndex: 300 })).toBeNull();
  });

  it('does not add a note to a page that fits', () => {
    const snapshot = formatSnapshot(pageOf([{ text: 'Save' }]), []);
    expect(snapshot).toContain('[0]<button >Save />');
    expect(snapshot).not.toContain('act_snapshot_more');
  });

  it('says when the page goes on below the part that was read', () => {
    const scrolled = { ...pageOf([{ text: 'Save' }]), scrollY: 100, visualViewportHeight: 700, scrollHeight: 1500 };
    expect(formatSnapshot(scrolled, [])).toMatch(/\nact_snapshot_below 700$/);
    expect(formatSnapshot({ ...scrolled, scrollY: 800 }, [])).not.toContain('act_snapshot_below');
    // Not between two parts: the elements still to come are on the screen
    expect(formatSnapshot({ ...page, scrollY: 0, visualViewportHeight: 700, scrollHeight: 1500 }, [])).not.toContain(
      'act_snapshot_below',
    );
  });

  it('never shows a typed password, also when the page copies it into another attribute', () => {
    const attributes = { type: 'password', value: 'hunter2pass', title: 'hunter2pass', 'aria-label': 'Password' };
    const { elementTree } = pageOf([{ tag: 'input', text: '', attributes }]);

    const snapshot = elementTree.clickableElementsToString();

    expect(snapshot).not.toContain('hunter2');
    expect(snapshot).toContain('••••••••');
    expect(snapshot).toContain('aria-label=Password');
  });
});
