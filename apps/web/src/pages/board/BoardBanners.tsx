import type { ReactNode } from 'react';
import { errorMessage } from '../../api';
import { ErrorBanner } from '../../components';
import { formatClockTime, type StreamConnectionState } from '../../streamStatus';

export type BoardBannerKey = 'projects-stale' | 'inbox' | 'stream';

export interface BoardBannersProps {
  projectsError: unknown;
  projectsHasData: boolean;
  /** `errorUpdatedAt` of the projects query (dismiss token for the stale banner). */
  projectsErrorUpdatedAt: number;
  dataAsOf: number;
  inboxError: unknown;
  inboxErrorUpdatedAt: number;
  streamState: StreamConnectionState;
  /** `since` of the current stream state (dismiss token for the stream banner). */
  streamSince: number;
  dismissed: Partial<Record<BoardBannerKey, number>>;
  onDismiss(key: BoardBannerKey, token: number): void;
  onRetryProjects(): void;
  onRetryInbox(): void;
  onRetryStream(): void;
}

/**
 * The four error / degradation banners of IX-10, rendered between the page
 * header and the live bar. None of them auto-dismisses; `Dismiss` hides a
 * banner until the underlying error changes again (token = errorUpdatedAt /
 * stream.since).
 */
export function BoardBanners({
  projectsError,
  projectsHasData,
  projectsErrorUpdatedAt,
  dataAsOf,
  inboxError,
  inboxErrorUpdatedAt,
  streamState,
  streamSince,
  dismissed,
  onDismiss,
  onRetryProjects,
  onRetryInbox,
  onRetryStream,
}: BoardBannersProps) {
  const clock = formatClockTime(dataAsOf) || '—';
  const banners: ReactNode[] = [];

  // IS-7: first load failed with no cached data. No Dismiss: there is nothing
  // to look at behind the banner.
  if (projectsError && !projectsHasData) {
    banners.push(
      <ErrorBanner
        key="projects-fatal"
        message={errorMessage(projectsError)}
        onRetry={onRetryProjects}
      />,
    );
  }

  // IS-8: a background refetch failed but cached rows are still on screen.
  if (projectsError && projectsHasData) {
    const token = projectsErrorUpdatedAt;
    if (dismissed['projects-stale'] !== token) {
      banners.push(
        <ErrorBanner
          key="projects-stale"
          message={`Could not refresh the board. Showing data from ${clock}.`}
          onRetry={onRetryProjects}
          onDismiss={() => onDismiss('projects-stale', token)}
        />,
      );
    }
  }

  // IS-9: inbox failed — waiting counts degrade, the rest of the board works.
  if (inboxError && projectsHasData) {
    const token = inboxErrorUpdatedAt;
    if (dismissed.inbox !== token) {
      banners.push(
        <ErrorBanner
          key="inbox"
          message="Items waiting for you are unavailable."
          onRetry={onRetryInbox}
          onDismiss={() => onDismiss('inbox', token)}
        />,
      );
    }
  }

  // IS-12 / IS-13: the global stream is reconnecting or gave up.
  if (streamState === 'reconnecting' || streamState === 'offline') {
    const token = streamSince;
    if (dismissed.stream !== token) {
      banners.push(
        <ErrorBanner
          key="stream"
          message={`Live updates are unavailable. Showing the last data from ${clock}.`}
          onRetry={onRetryStream}
          onDismiss={() => onDismiss('stream', token)}
        />,
      );
    }
  }

  if (banners.length === 0) return null;
  return <div className="board-banners">{banners}</div>;
}
