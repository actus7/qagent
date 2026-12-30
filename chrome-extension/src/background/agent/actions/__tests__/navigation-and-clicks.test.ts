import { describe, expect, it, vi } from 'vitest';
import type { BrowserContextLike, BrowserPageLike } from '../../../browser/types';
import { AgentContext } from '../../types';
import { InvalidInputError } from '../action';
import { createGetTextAction } from '../content';
import { createClickAction, createFillAction } from '../interaction';
import { createOpenAction } from '../navigation';
import { createScrollIntoViewAction } from '../scroll';
import { createOpenTabAction } from '../tabs';

vi.mock('@extension/i18n', () => ({ t: (key: string, args: string[] = []) => [key, ...args].join(' ') }));

/** A browser whose click opens tab 2, unless told otherwise. */
function createBrowser({ opensTab = true, switchTab = vi.fn(async () => {}) } = {}) {
  let tabs = [{ id: 1, url: 'https://a.test/', title: 'A' }];
  const open = async () => {
    if (opensTab) tabs = [...tabs, { id: 2, url: 'https://b.test/', title: 'B' }];
  };
  const page = {
    clickBySelector: vi.fn(open),
    clickByTarget: vi.fn(async () => {
      await open();
      return 'a "Open B"';
    }),
    getTextBySelector: vi.fn(async () => 'text'),
    inputTextBySelector: vi.fn(async (_vision: boolean, selector: string) => selector === '#password'),
    inputTextByTarget: vi.fn(async () => true),
    scrollIntoViewBySelector: vi.fn(async () => {}),
    getCachedState: () => null,
    getState: async () => ({ selectorMap: new Map() }),
  };
  const browserContext = {
    getCurrentPage: async () => page as unknown as BrowserPageLike,
    getAllTabIds: async () => new Set(tabs.map(tab => tab.id)),
    getTabInfos: async () => tabs,
    switchTab,
    navigateTo: vi.fn(async () => {}),
    openTab: vi.fn(async () => {}),
  };
  const eventManager = { emit: async () => {} };
  const context = new AgentContext(
    'task',
    browserContext as unknown as BrowserContextLike,
    {} as never,
    eventManager as never,
    {},
  );
  return { context, browserContext, page };
}

describe('a click that opens a tab', () => {
  it.each([
    ['selector', { selector: 'a' }],
    ['target', { target: { text: 'Open B' } }],
  ])('by %s, moves to the new tab and names it', async (_kind, input) => {
    const { context, browserContext } = createBrowser();

    const result = await createClickAction(context).call(input);

    expect(browserContext.switchTab).toHaveBeenCalledWith(2);
    expect(result.error).toBeNull();
    expect(result.extractedContent).toContain('act_click_newTabOpened 2 https://b.test/');
  });

  it('stays a done click when the new tab cannot be used', async () => {
    const switchTab = vi.fn(async () => {
      throw new Error('No tab with id: 2');
    });
    const { context } = createBrowser({ switchTab });

    const result = await createClickAction(context).call({ selector: 'a' });

    expect(result.error).toBeNull();
    expect(result.extractedContent).toContain('act_click_newTabNotUsable 2 https://b.test/');
  });

  it('says nothing about tabs when none opened', async () => {
    const { context, browserContext } = createBrowser({ opensTab: false });

    const result = await createClickAction(context).call({ selector: 'a' });

    expect(browserContext.switchTab).not.toHaveBeenCalled();
    expect(result.extractedContent).not.toContain('newTab');
  });
});

describe('an address the browser cannot open', () => {
  it.each([
    ['www.example.com', 'https://www.example.com'],
    ['nope', 'https://nope'],
    ['localhost:3000', 'https://localhost:3000'],
    ['chrome://settings', 'https://example.com'],
    ['about:blank', 'https://example.com'],
    ['http://', 'https://example.com'],
  ])('%s is refused with one to try', async (url, suggestion) => {
    const { context, browserContext } = createBrowser();

    const results = [await createOpenAction(context).call({ url }), await createOpenTabAction(context).call({ url })];

    expect(results.map(result => result.error)).toEqual(Array(2).fill(`act_errors_badUrl ${url} ${suggestion}`));
    expect(browserContext.navigateTo).not.toHaveBeenCalled();
    expect(browserContext.openTab).not.toHaveBeenCalled();
  });

  it('a normal address goes through', async () => {
    const { context, browserContext } = createBrowser();
    expect((await createOpenAction(context).call({ url: 'http://localhost:3000/a' })).error).toBeNull();
    expect(browserContext.navigateTo).toHaveBeenCalledWith('http://localhost:3000/a');
  });
});

describe('a ref that is not in the snapshot', () => {
  it('is refused by get_text and scrollintoview too, before they touch the page', async () => {
    const { context, page } = createBrowser();

    const read = await createGetTextAction(context).call({ selector: '@e1' });
    const scrolled = await createScrollIntoViewAction(context).call({ selector: '@e1' });

    expect([read.error, scrolled.error]).toEqual(Array(2).fill('act_errors_elementNotExist 1'));
    expect(page.getTextBySelector).not.toHaveBeenCalled();
    expect(page.scrollIntoViewBySelector).not.toHaveBeenCalled();
  });
});

describe('typed text', () => {
  it('is repeated in the result, except in a password field', async () => {
    const { context } = createBrowser();
    const fill = async (input: object) => (await createFillAction(context).call(input)).extractedContent;

    expect(await fill({ selector: '#name', text: 'Ada' })).toBe('act_inputText_ok Ada #name');
    expect(await fill({ selector: '#password', text: 'hunter2' })).toBe('act_inputText_ok •••••••• #password');
    expect(await fill({ target: { text: 'Password' }, text: 'hunter2' })).not.toContain('hunter2');
  });
});

describe('invalid input', () => {
  it('names the action, the wrong field, the accepted fields and the ones it does not know', async () => {
    const { context } = createBrowser();

    const error = await createFillAction(context)
      .call({ selector: '@e1', value: 'x' })
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(InvalidInputError);
    const { message } = error as Error;
    expect(message).toMatch(/^Invalid input for fill: text: /);
    expect(message).toContain('Accepted fields: intent, selector, target, text.');
    expect(message).toContain('Not recognized: value.');
  });
});
