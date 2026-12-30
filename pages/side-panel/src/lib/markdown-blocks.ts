// An unindented line that is not a list item: a blank line before it always ends the previous top-level block.
const BLOCK_START = /^(?![-*+](?:\s|$)|\d+[.)](?:\s|$))\S/;
// Group 1 is the fence marker, group 2 the rest of the line. A backtick fence has no other backtick on its line.
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)/;
// Reference and footnote definitions apply to the whole text, so a text that has one cannot be split.
const DEFINITION = /^ {0,3}\[[^\]]+\]:/m;

/**
 * Splits Markdown into top-level blocks that render the same alone as in the whole text. While an answer streams the
 * blocks are append-only, so each one keeps its index and only the last one has to be parsed again.
 */
export function splitMarkdownBlocks(content: string): string[] {
  if (DEFINITION.test(content)) return [content];
  const blocks: string[] = [];
  let blockStart = 0;
  let offset = 0;
  let openFence = '';
  let isPreviousBlank = false;
  for (const line of content.split('\n')) {
    if (!openFence && isPreviousBlank && BLOCK_START.test(line)) {
      blocks.push(content.slice(blockStart, offset));
      blockStart = offset;
    }
    const fence = FENCE.exec(line);
    if (fence && !openFence) openFence = fence[1];
    else if (fence?.[1].startsWith(openFence) && !fence[2].trim()) openFence = '';
    isPreviousBlank = !line.trim();
    offset += line.length + 1;
  }
  blocks.push(content.slice(blockStart));
  return blocks;
}
