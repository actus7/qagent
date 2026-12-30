import { describe, expect, it, vi } from 'vitest';
import { DOMElementNode, DOMTextNode } from '../../../browser/dom/views';
import { matchElement, resolveActionSelector } from '../element-resolver';
import type { AgentContext } from '../../types';
import type { BrowserPageLike } from '../../../browser/types';

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));

function node(
  tag: string,
  xpath: string,
  attributes: Record<string, string>,
  index: number,
  text = '',
): DOMElementNode {
  const body = new DOMElementNode({
    tagName: 'body',
    xpath: 'html/body',
    attributes: {},
    children: [],
    isVisible: true,
  });
  const element = new DOMElementNode({
    tagName: tag,
    xpath,
    attributes,
    children: [],
    isVisible: true,
    highlightIndex: index,
    parent: body,
  });
  if (text) element.children.push(new DOMTextNode(text, true, element));
  return element;
}

/** Buttons without any attribute, side by side, as a plain list of actions renders them. */
const buttons = (...texts: string[]) =>
  texts.map((text, i) => node('button', `html/body/button[${i + 1}]`, {}, i, text));

const mapOf = (...nodes: DOMElementNode[]) => new Map(nodes.map(n => [n.highlightIndex as number, n]));

describe('matchElement', () => {
  it('finds the element again when content inserted above shifted its xpath and index', async () => {
    const seen = node('button', 'html/body/button[1]', { id: 'save' }, 3);
    const banner = node('a', 'html/body/a[1]', { href: '/promo' }, 3);
    const moved = node('button', 'html/body/button[2]', { id: 'save' }, 4);
    expect(matchElement(seen, [banner, moved], [seen])).toBe(moved);
  });

  it('returns null when two candidates look the same and the xpath does not decide', async () => {
    const seen = node('button', 'html/body/button[1]', { class: 'row' }, 1);
    const a = node('button', 'html/body/button[2]', { class: 'row' }, 2);
    const b = node('button', 'html/body/button[3]', { class: 'row' }, 3);
    expect(matchElement(seen, [a, b], [seen])).toBeNull();
  });

  it('follows a button by its text when a sibling inserted above took over its xpath', () => {
    const seen = buttons('Edit plan', 'Cancel plan', 'Delete account');
    const now = buttons('Accept cookies', 'Edit plan', 'Cancel plan', 'Delete account');

    expect(matchElement(seen[0], now, seen)).toBe(now[1]);
    expect(matchElement(seen[2], now, seen)).toBe(now[3]);
  });

  it('follows a row of a list that was reordered', () => {
    const seen = buttons('Alice', 'Bob', 'Carol');
    const now = buttons('Carol', 'Alice', 'Bob');

    expect(matchElement(seen[0], now, seen)).toBe(now[1]);
  });

  it('refuses the element that replaced the seen one at the same place', () => {
    const seen = buttons('Next');

    expect(matchElement(seen[0], buttons('Buy now'), seen)).toBeNull();
  });

  it('refuses a row among identical ones when a row was added, and keeps it when nothing moved', () => {
    const seen = buttons('Delete', 'Delete');

    expect(matchElement(seen[1], buttons('Delete', 'Delete', 'Delete'), seen)).toBeNull();
    const same = buttons('Delete', 'Delete');
    expect(matchElement(seen[1], same, seen)).toBe(same[1]);
  });

  it('keeps an element whose text only ticks', () => {
    const seen = buttons('Resend in 30s', 'Help');
    const now = buttons('Resend in 29s', 'Help');

    expect(matchElement(seen[0], now, seen)).toBe(now[0]);
  });

  it('keeps an element whose state changed: a submit button that filling the form enabled', () => {
    const seen = node('button', 'html/body/button[1]', { class: 'btn', disabled: '' }, 2, 'Sign in');
    const now = node('button', 'html/body/button[1]', { class: 'btn ready' }, 2, 'Sign in');

    expect(matchElement(seen, [now], [seen])).toBe(now);
  });

  it('refuses the radio that took the place of another one', () => {
    const seen = node('input', 'html/body/input[1]', { type: 'radio', name: 'plan', value: 'free' }, 0);
    const now = node('input', 'html/body/input[1]', { type: 'radio', name: 'plan', value: 'paid' }, 0);

    expect(matchElement(seen, [now], [seen])).toBeNull();
  });
});

/** A table body with one row per name; each row has the name and the same buttons. */
function rows(names: string[], labels = ['Delete']): DOMElementNode[] {
  const element = (tagName: string, xpath: string, parent: DOMElementNode | null, highlightIndex: number | null) => {
    const created = new DOMElementNode({
      tagName,
      xpath,
      attributes: {},
      children: [],
      isVisible: true,
      parent,
      highlightIndex,
    });
    parent?.children.push(created);
    return created;
  };
  const body = element('tbody', 'tbody', null, null);
  return names.flatMap((name, i) => {
    const row = element('tr', `tbody/tr[${i + 1}]`, body, null);
    const cell = element('td', `tbody/tr[${i + 1}]/td[1]`, row, null);
    cell.children.push(new DOMTextNode(name, true, cell));
    const actions = element('td', `tbody/tr[${i + 1}]/td[2]`, row, null);
    return labels.map((label, j) => {
      const xpath = `tbody/tr[${i + 1}]/td[2]/button[${j + 1}]`;
      const button = element('button', xpath, actions, i * labels.length + j);
      button.children.push(new DOMTextNode(label, true, button));
      return button;
    });
  });
}

describe('matchElement in a list', () => {
  it('refuses the same button of another row after the list changed page', () => {
    const seen = rows(['Ana', 'Bob', 'Caio']);

    expect(matchElement(seen[0], rows(['Dora', 'Eva', 'Fabio']), seen)).toBeNull();
    const same = rows(['Ana', 'Bob', 'Caio']);
    expect(matchElement(seen[0], same, seen)).toBe(same[0]);
  });

  it('looks above the cell when every row has the same group of buttons', () => {
    const seen = rows(['Ana', 'Bob'], ['Edit', 'Delete']);

    expect(matchElement(seen[1], rows(['Dora', 'Eva'], ['Edit', 'Delete']), seen)).toBeNull();
  });

  it('refuses a numbered button that replaced another one, which is no ticking counter', () => {
    const seen = buttons('Refund order 1001', 'Refund order 1002');

    expect(matchElement(seen[0], buttons('Refund order 1004', 'Refund order 1005'), seen)).toBeNull();
    const moved = buttons('Refund order 1000', 'Refund order 1001');
    expect(matchElement(seen[0], moved, seen)).toBe(moved[1]);
  });

  it('refuses the first row of the next page although only the first row has its class', () => {
    const [seen, now] = [rows(['Ana', 'Bob']), rows(['Dora', 'Eva'])];
    seen[0].attributes = { class: 'first' };
    now[0].attributes = { class: 'first' };

    expect(matchElement(seen[0], now, seen)).toBeNull();
  });
});

describe('resolveActionSelector', () => {
  const pageWith = (current: Map<number, DOMElementNode>) =>
    ({
      getCachedState: () => ({ selectorMap: current }),
      getState: vi.fn(async () => ({ selectorMap: current })),
    }) as unknown as BrowserPageLike;

  it('rewrites the index the model saw to the index of the same element now', async () => {
    const seen = node('button', 'html/body/button[1]', { id: 'save' }, 3);
    const moved = node('button', 'html/body/button[2]', { id: 'save' }, 4);
    const banner = node('a', 'html/body/a[1]', { href: '/promo' }, 3);
    const context = { actionState: { selectorMap: mapOf(seen) } } as unknown as AgentContext;

    const resolved = await resolveActionSelector(context, pageWith(mapOf(banner, moved)), '@e3');

    expect(resolved).toEqual({ selector: '@e4', node: moved });
  });

  it('fails instead of acting on another element when the element is gone', async () => {
    const seen = node('button', 'html/body/button[1]', { id: 'save' }, 3);
    const other = node('a', 'html/body/a[1]', { href: '/promo' }, 3);
    const context = { actionState: { selectorMap: mapOf(seen) } } as unknown as AgentContext;

    const resolved = await resolveActionSelector(context, pageWith(mapOf(other)), '@e3');

    expect(resolved).toEqual({ error: 'act_errors_elementChanged' });
  });

  it('passes CSS selectors through unchanged', async () => {
    const context = { actionState: null } as unknown as AgentContext;
    expect(await resolveActionSelector(context, pageWith(new Map()), '#login')).toEqual({
      selector: '#login',
      node: null,
    });
  });

  it('refuses an index the snapshot did not have instead of taking whatever has it now', async () => {
    const context = { actionState: { selectorMap: new Map() } } as unknown as AgentContext;
    const page = pageWith(mapOf(node('button', 'html/body/button[1]', { id: 'delete' }, 3)));

    expect(await resolveActionSelector(context, page, '@e3')).toEqual({ error: 'act_errors_elementNotExist' });
  });

  it('reports an index that does not exist by its own message, not as a bad CSS selector', async () => {
    const context = { actionState: null } as unknown as AgentContext;

    expect(await resolveActionSelector(context, pageWith(new Map()), '@e99')).toEqual({
      error: 'act_errors_elementNotExist',
    });
  });

  it('reads the page again, without waiting for it to settle, when the seen state is stale', async () => {
    const seen = node('button', 'html/body/button[1]', { id: 'save' }, 3);
    const lastRead = node('button', 'html/body/button[2]', { id: 'save' }, 4);
    const now = node('button', 'html/body/button[3]', { id: 'save' }, 5);
    const context = { actionState: { selectorMap: mapOf(seen), stale: true } } as unknown as AgentContext;
    const getState = vi.fn(async () => ({ selectorMap: mapOf(now) }));
    const page = { getCachedState: () => ({ selectorMap: mapOf(lastRead) }), getState } as unknown as BrowserPageLike;

    expect(await resolveActionSelector(context, page, '@e3')).toEqual({ selector: '@e5', node: now });
    expect(getState).toHaveBeenCalledWith(false, false, false);
  });
});
