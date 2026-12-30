import { describe, expect, it } from 'vitest';
// The side panel has no test runner of its own, so its pure helper is tested here.
import { splitMarkdownBlocks } from '../../../../pages/side-panel/src/lib/markdown-blocks';

describe('splitMarkdownBlocks', () => {
  it('splits paragraphs, headings and code so each block parses alone', () => {
    expect(splitMarkdownBlocks('# Title\n\ntext\n\n```js\na\n\nb\n```\n\nend')).toEqual([
      '# Title\n\n',
      'text\n\n',
      '```js\na\n\nb\n```\n\n',
      'end',
    ]);
  });

  it('keeps earlier blocks unchanged while the text grows', () => {
    const text = 'one\n\n- a\n\n- b\n\n| a |\n|--|\n| 1 |\n\nlast';
    const final = splitMarkdownBlocks(text);
    for (let length = 1; length < text.length; length += 1) {
      const partial = splitMarkdownBlocks(text.slice(0, length));
      expect(final.slice(0, partial.length - 1)).toEqual(partial.slice(0, -1));
    }
  });

  it.each([
    ['a loose list', '1. a\n\n   more\n\n2. b\n\n-\n\n-\tc'],
    ['a code block with another fence line inside', '```md\n# x\n\n```js\n\nfoo\n```'],
    ['a longer fence around a shorter one', '````md\n```js\n\na\n```\n\nb\n````'],
    ['a tilde fence around backticks', '~~~\n```\n\na\n~~~'],
    ['a text with a reference definition', 'see [a]\n\ntext\n\n[a]: https://example.com'],
  ])('does not cut %s', (_name, text) => {
    expect(splitMarkdownBlocks(text)).toEqual([text]);
  });

  it('does not take inline code with three backticks for an open fence', () => {
    expect(splitMarkdownBlocks('```npm i```\n\n```js\na\n\nb\n```')).toEqual(['```npm i```\n\n', '```js\na\n\nb\n```']);
  });
});
