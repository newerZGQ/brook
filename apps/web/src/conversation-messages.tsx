import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { splitProjectPaths } from './project-links';

/** Render message text with project paths turned into links. */
export function renderMessageText(text: string): ReactNode[] {
  return splitProjectPaths(text).map((segment, index) =>
    segment.type === 'link' && segment.to ? (
      <Link key={`link-${index}`} to={segment.to}>
        {segment.text}
      </Link>
    ) : (
      <Fragment key={`text-${index}`}>{segment.text}</Fragment>
    ),
  );
}
