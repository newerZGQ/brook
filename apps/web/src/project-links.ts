export interface ProjectLinkSegment {
  type: 'text' | 'link';
  text: string;
  to?: string;
}

export const PROJECT_PATH_PATTERN = /\/projects\/[A-Za-z0-9][A-Za-z0-9_-]*/g;

/**
 * Split assistant message text into plain text and `/projects/<id>` link
 * segments. Pure presentation helper: the message itself is not changed.
 */
export function splitProjectPaths(text: string): ProjectLinkSegment[] {
  const segments: ProjectLinkSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(PROJECT_PATH_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ type: 'text', text: text.slice(last, index) });
    segments.push({ type: 'link', text: match[0], to: match[0] });
    last = index + match[0].length;
  }
  if (last < text.length) segments.push({ type: 'text', text: text.slice(last) });
  if (segments.length === 0) segments.push({ type: 'text', text });
  return segments;
}
