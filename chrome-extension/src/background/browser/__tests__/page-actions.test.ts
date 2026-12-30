import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ElementHandle, Page as PuppeteerPage } from 'puppeteer-core/internal/puppeteer-core-browser.js';
vi.mock('webextension-polyfill', () => ({}));
vi.mock('../page-scroll', async importOriginal => ({
  ...(await importOriginal<object>()),
  scrollIntoViewIfNeeded: vi.fn(async () => {}),
  waitForElementStability: vi.fn(async () => {}),
}));
vi.mock('../../overlay/overlayMessaging', () => ({ showAgentPointer: vi.fn(async () => {}) }));
import Page from '../page';
import { readTextInPage } from '../content-script/page-ops';
import {
  clickWithFallback,
  easedClick,
  QAGENT_OVERLAY_HOST_ID,
  readElementText,
  scrollToTextOnPage,
} from '../page-elements';
import { typeIntoSelectorElement } from '../page-input';
import { scrollIntoViewIfNeeded } from '../page-scroll';
import { DEFAULT_BROWSER_CONTEXT_CONFIG } from '../views';

afterEach(() => vi.unstubAllGlobals());

/** A page whose overlay starts hit-testable; records for each mouse event whether the overlay could have taken it. */
function createPage() {
  let inert = false;
  const events: string[] = [];
  vi.stubGlobal('document', {
    getElementById: (id: string) =>
      id === QAGENT_OVERLAY_HOST_ID ? { toggleAttribute: (_name: string, on: boolean) => (inert = on) } : null,
  });
  const record = (name: string) => async () => void events.push(`${name}:${inert ? 'page' : 'overlay'}`);
  const page = {
    evaluate: async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args),
    mouse: { move: async () => {}, down: record('down'), up: record('up'), click: record('click') },
  } as unknown as PuppeteerPage;
  return { page, events, record, isInert: () => inert };
}

function createAttachedPage(puppeteerPage: PuppeteerPage): Page {
  const page = new Page(1, 'https://example.com', 'Example');
  (page as unknown as { _puppeteerPage: PuppeteerPage })._puppeteerPage = puppeteerPage;
  return page;
}

describe('mouse presses under the QAgent Stop button', () => {
  const box = { x: 0, y: 0, width: 10, height: 10 };

  it('clickAt reaches the page and makes the overlay clickable again', async () => {
    const { page, events, isInert } = createPage();
    await createAttachedPage(page).clickAt({ x: 5, y: 5 }, { button: 'left', clickCount: 1, modifiers: [] });
    expect(events).toEqual(['click:page']);
    expect(isInert()).toBe(false);
  });

  it('dragBetween presses and releases on the page', async () => {
    const { page, events, isInert } = createPage();
    await createAttachedPage(page).dragBetween({ x: 5, y: 5 }, { x: 9, y: 9 }, 2);
    expect(events).toEqual(['down:page', 'up:page']);
    expect(isInert()).toBe(false);
  });

  it('easedClick and clickWithFallback press the page, whatever frame the element is in', async () => {
    const { page, events, record, isInert } = createPage();
    const element = { evaluate: async () => null, boundingBox: async () => box, click: record('click') };
    await easedClick(page, element as unknown as ElementHandle, 'fail');
    await clickWithFallback(page, element as unknown as ElementHandle, 'fail');
    expect(events).toEqual(['down:page', 'up:page', 'click:page']);
    expect(isInert()).toBe(false);
  });

  it('makes the overlay clickable again when the press fails', async () => {
    const { page, isInert } = createPage();
    page.mouse.click = () => Promise.reject(new Error('Target closed'));
    const click = createAttachedPage(page).clickAt({ x: 5, y: 5 }, { button: 'left', clickCount: 1, modifiers: [] });
    await expect(click).rejects.toThrow('Target closed');
    expect(isInert()).toBe(false);
  });
});

describe('scrollToTextOnPage', () => {
  it('stops at the nth visible match and releases every handle', async () => {
    const matches = [false, true, true, true].map(visible => ({
      evaluate: vi.fn(async () => visible),
      dispose: vi.fn(async () => {}),
    }));
    const page = { $$: async () => matches } as unknown as PuppeteerPage;

    expect(await scrollToTextOnPage(page, 'text', 2)).toBe(true);

    expect(scrollIntoViewIfNeeded).toHaveBeenLastCalledWith(matches[2]);
    expect(matches[3].evaluate).not.toHaveBeenCalled();
    for (const match of matches) expect(match.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('typing', () => {
  const typeInto = async (maxLength: number, text: string) => {
    class FakeInput {
      maxLength = maxLength;
    }
    vi.stubGlobal('HTMLInputElement', FakeInput);
    const type = vi.fn(async () => {});
    const element = { evaluate: async (fn: (el: unknown) => unknown) => fn(new FakeInput()), type };
    await typeIntoSelectorElement(element as unknown as ElementHandle, '#field', text, false);
    return type.mock.calls;
  };

  it('does not pause between characters', async () => {
    expect(await typeInto(-1, 'x'.repeat(200))).toEqual([['x'.repeat(200), { delay: 0 }]]);
    expect(await typeInto(6, '123456')).toEqual([['123456', { delay: 0 }]]);
  });

  it('pauses when a code is split over several inputs, so the page can move the focus', async () => {
    expect(await typeInto(1, '123456')).toEqual([['123456', { delay: 50 }]]);
  });
});

describe('Page.getState', () => {
  it('skips the wait for a quiet page when asked not to settle', async () => {
    const page = createAttachedPage(createPage().page);
    const wait = vi.spyOn(page, 'waitForPageAndFramesLoad').mockResolvedValue();
    vi.spyOn(page, '_updateState').mockResolvedValue({ url: '' } as Awaited<ReturnType<Page['_updateState']>>);

    await page.getState(false, false, false);
    expect(wait).not.toHaveBeenCalled();

    await page.getState();
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('does not draw boxes on the page unless a task turns them on', () => {
    expect(DEFAULT_BROWSER_CONTEXT_CONFIG.displayHighlights).toBe(false);
  });
});

describe('text of a field', () => {
  class Field {
    constructor(
      public type: string,
      public value: string,
    ) {}
  }

  it('never returns a typed password, on either engine', () => {
    vi.stubGlobal('Element', Field);
    vi.stubGlobal('HTMLInputElement', Field);
    vi.stubGlobal('HTMLTextAreaElement', class {});
    for (const [field, expected] of [
      [new Field('password', 'hunter2pass'), '••••••••'],
      [new Field('password', ''), ''],
      [new Field('text', 'Ada'), 'Ada'],
    ] as const) {
      vi.stubGlobal('document', { querySelector: () => field });
      expect(readElementText(field as unknown as Element)).toBe(expected);
      expect(readTextInPage({ css: '#field' })).toEqual({ ok: true, text: expected });
    }
  });
});
