import { memo } from 'react';
import type { ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { splitMarkdownBlocks } from '../lib/markdown-blocks';

const plugins = [remarkGfm];
// Module constants: a new `components` object per render made react-markdown re-parse the whole answer each time
const components: ComponentProps<typeof ReactMarkdown>['components'] = {
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  img: ({ alt, src }) => (
    <a href={src} target="_blank" rel="noopener noreferrer">
      {alt || 'Imagem'}
    </a>
  ),
  table: ({ children }) => (
    <div className="assistant-table-scroll">
      <table>{children}</table>
    </div>
  ),
};

const MarkdownBlock = memo(function MarkdownBlock({ content }: { content: string }) {
  return (
    <ReactMarkdown remarkPlugins={plugins} components={components}>
      {content}
    </ReactMarkdown>
  );
});

function ResponseMarkdown({ content }: { content: string }) {
  return (
    <div className="assistant-markdown">
      {splitMarkdownBlocks(content).map((block, index) => (
        // eslint-disable-next-line @eslint-react/no-array-index-key -- a streamed answer only appends blocks
        <MarkdownBlock key={index} content={block} />
      ))}
    </div>
  );
}

export default memo(ResponseMarkdown);
