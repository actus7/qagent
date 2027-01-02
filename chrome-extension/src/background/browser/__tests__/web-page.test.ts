import { expect, it } from 'vitest';
import { isAutomatableWebUrl } from '../web-page';

it.each([
  ['https://example.com/', true],
  ['https://chrome.google.com/intl/pt-BR/chrome/', true],
  ['https://chrome.google.com/webstore/devconsole/abc', false],
  ['https://chromewebstore.google.com/detail/x', false],
  ['https://microsoftedge.microsoft.com/addons/detail/x', false],
  ['chrome://extensions', false],
  [undefined, false],
])('%s can be automated: %s', (url, expected) => {
  expect(isAutomatableWebUrl(url)).toBe(expected);
});
