import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { splitProjectPaths } from './project-links';

export interface MarkdownContentProps {
  text: string;
  className?: string;
  remarkPlugins?: NonNullable<Options['remarkPlugins']>;
}

function textOf(children: ReactNode): string | null {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children) && children.every((child) => typeof child === 'string')) {
    return children.join('');
  }
  return null;
}

function isProjectPath(text: string): boolean {
  const segments = splitProjectPaths(text);
  return segments.length === 1 && segments[0].type === 'link' && segments[0].to === text;
}

const components: Components = {
  a: ({ href, children, node: _node, ...rest }) => {
    if (href && href.startsWith('/') && !href.startsWith('//')) {
      return (
        <Link to={href} {...rest}>
          {children}
        </Link>
      );
    }
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  },
  code: ({ className, children, node: _node, ...rest }) => {
    const text = textOf(children);
    const isBlock = typeof className === 'string' && className.startsWith('language-');
    if (!isBlock && text && isProjectPath(text)) {
      return (
        <Link to={text}>
          <code {...rest}>{children}</code>
        </Link>
      );
    }
    return (
      <code className={className} {...rest}>
        {children}
      </code>
    );
  },
  table: ({ children }) => (
    <div className="markdown-table-wrap">
      <table>{children}</table>
    </div>
  ),
};

/**
 * Shared Markdown renderer: sanitized, raw HTML skipped, GFM tables and other
 * GFM syntax enabled by default. Use `remarkPlugins` to add plugins.
 */
export function MarkdownContent({ text, className, remarkPlugins }: MarkdownContentProps) {
  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins ?? [remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        skipHtml
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
