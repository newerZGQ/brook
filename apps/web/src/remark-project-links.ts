import { splitProjectPaths } from './project-links';

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

/** Node types whose text must stay literal (no `/projects/<id>` link injection). */
const SKIPPED_NODE_TYPES = new Set(['code', 'inlineCode', 'link', 'linkReference']);

function transformChildren(node: MarkdownNode): void {
  if (!node.children || SKIPPED_NODE_TYPES.has(node.type)) return;
  const nextChildren: MarkdownNode[] = [];
  for (const child of node.children) {
    if (child.type !== 'text' || typeof child.value !== 'string') {
      transformChildren(child);
      nextChildren.push(child);
      continue;
    }
    const segments = splitProjectPaths(child.value);
    if (segments.length === 1 && segments[0].type === 'text') {
      nextChildren.push(child);
      continue;
    }
    for (const segment of segments) {
      if (segment.type === 'link' && segment.to) {
        nextChildren.push({
          type: 'link',
          url: segment.to,
          children: [{ type: 'text', value: segment.text }],
        });
      } else if (segment.text) {
        nextChildren.push({ type: 'text', value: segment.text });
      }
    }
  }
  node.children = nextChildren;
}

/**
 * Remark plugin that turns `/projects/<id>` paths in Markdown text into links
 * (same semantics as the plain-text `splitProjectPaths` helper). Code blocks
 * and inline code are skipped here; inline code paths are handled by the
 * `code` component in `MarkdownContent`.
 */
export function remarkProjectLinks() {
  return (tree: MarkdownNode): void => {
    transformChildren(tree);
  };
}
