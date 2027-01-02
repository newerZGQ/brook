import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { InboxItem, InboxItemKind } from '@brook/contracts';
import { Loading, EmptyState, PageHeader } from '../../components';
import { useInbox, useMediaQuery, useProjects } from '../../hooks';
import { IconButton, PauseIcon, PlayIcon, RefreshIcon } from '../../icons';
import { useStreamStatus } from '../../streamStatus';
import type { ProjectSummary } from '../../types';
import {
  announcementFor,
  buildRow,
  capGroups,
  countBuckets,
  filterRows,
  groupRows,
  pendingByProject,
  type BoardBucket,
  type BoardAnnouncementState,
} from './boardDerive';
import { useBoardMotion } from './boardMotion';
import { BoardBanners, type BoardBannerKey } from './BoardBanners';
import { BoardGroups } from './BoardGroups';
import { BoardLiveBar } from './BoardLiveBar';
import { BoardTiles } from './BoardTiles';
import { BoardToolbar } from './BoardToolbar';

interface BoardSnapshot {
  readonly projects: readonly ProjectSummary[];
  readonly inboxItems: readonly InboxItem[] | null;
  readonly dataAsOf: number;
}

const EMPTY_PROJECTS: readonly ProjectSummary[] = [];

/**
 * `/board` — read-only overview of every project (IX-1).
 *
 * Everything is derived on the client from the two existing queries
 * (`['projects']`, `['inbox','all']`); the page adds no request, no poller and
 * no second EventSource. Freezing ("Pause live updates") renders a page-level
 * snapshot and never touches the query cache.
 */
export function BoardPage() {
  const projectsQuery = useProjects();
  const inboxQuery = useInbox();
  const stream = useStreamStatus();
  const motion = useBoardMotion();
  // Narrow layouts move the two page actions into the live card, so the top of
  // the page is not an actions-only row. The buttons are rendered exactly once:
  // in the live card when it exists, otherwise (loading / fatal error) they stay
  // in the header so Refresh and Resume never disappear.
  const narrowLayout = useMediaQuery('(max-width: 760px)');

  const [selectedBucket, setSelectedBucket] = useState<BoardBucket | null>(null);
  const [search, setSearch] = useState('');
  const [frozen, setFrozen] = useState(false);
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [dismissedTokens, setDismissedTokens] = useState<
    Partial<Record<BoardBannerKey, number>>
  >({});
  const [announcement, setAnnouncement] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  const inboxError = inboxQuery.isError;
  const inboxItems = inboxError ? null : (inboxQuery.data?.items ?? null);
  const inboxAvailable = inboxItems !== null;

  // Loading gate is a superset of `projectsQuery.isLoading`: it also covers the
  // window where projects already arrived but inbox is still pending, so the
  // Needs you tile never flashes a false "unavailable" dash.
  const pageLoading =
    projectsQuery.isLoading ||
    (inboxQuery.isPending && !inboxError && !projectsQuery.isError);
  const hasProjectsData = projectsQuery.data !== undefined;
  const showData = hasProjectsData && !pageLoading;
  const projectsFatal = projectsQuery.isError && !hasProjectsData;
  // Freezing takes a snapshot of what is on screen. Without data there is
  // nothing to freeze: an empty snapshot would later hide the real rows behind
  // `0 / 0 / 0 / 0 / 0` + `No projects yet` with no error to explain it (CR-1).
  const freezeDisabled = pageLoading || !hasProjectsData;

  const effectiveProjects =
    frozen && snapshot ? snapshot.projects : (projectsQuery.data ?? EMPTY_PROJECTS);
  const effectiveInbox = frozen && snapshot ? snapshot.inboxItems : inboxItems;
  const dataAsOf = frozen && snapshot ? snapshot.dataAsOf : projectsQuery.dataUpdatedAt;
  const effectiveInboxAvailable = effectiveInbox !== null;

  const pending = useMemo(() => pendingByProject(effectiveInbox), [effectiveInbox]);
  const counts = useMemo(
    () => countBuckets(effectiveProjects, pending, effectiveInboxAvailable),
    [effectiveProjects, pending, effectiveInboxAvailable],
  );
  const rows = useMemo(
    () =>
      effectiveProjects.map((project) =>
        buildRow(project, pending.get(project.id) ?? [], effectiveInboxAvailable),
      ),
    [effectiveProjects, pending, effectiveInboxAvailable],
  );
  const firstPendingKind = useMemo<InboxItemKind | null>(() => {
    for (const row of rows) {
      if (row.bucket === 'needs_you' && row.pending.length > 0) return row.pending[0].kind;
    }
    return null;
  }, [rows]);
  const visible = useMemo(
    () => filterRows(rows, selectedBucket, search),
    [rows, selectedBucket, search],
  );
  const groups = useMemo(() => groupRows(visible), [visible]);
  const capped = useMemo(() => capGroups(groups, showAll), [groups, showAll]);
  const projectTotal = effectiveProjects.length;
  const noProjects = effectiveProjects.length === 0;
  const filtered = selectedBucket !== null || search.trim() !== '';

  // Live region text: only Needs you count changes and connection transitions.
  const needsYouCount = counts.needs_you;
  const prevAnnouncement = useRef<BoardAnnouncementState | null>(null);
  useEffect(() => {
    if (pageLoading) return;
    const next: BoardAnnouncementState = {
      needsYouCount,
      inboxAvailable,
      streamState: stream.state,
    };
    const prev = prevAnnouncement.current;
    // While frozen the baseline still moves forward (so resuming never replays
    // an old transition), but nothing is written to the live region (IS-14).
    prevAnnouncement.current = next;
    const text = announcementFor(prev, next, frozen);
    if (text) setAnnouncement(text);
  }, [needsYouCount, inboxAvailable, stream.state, pageLoading, frozen]);

  const toggleBucket = (bucket: BoardBucket) => {
    setSelectedBucket((current) => (current === bucket ? null : bucket));
  };
  const clearFilter = () => setSelectedBucket(null);
  const clearSearch = () => setSearch('');
  const clearBoth = () => {
    setSelectedBucket(null);
    setSearch('');
  };

  const handleRefresh = () => {
    void (async () => {
      const [projectsResult, inboxResult] = await Promise.all([
        projectsQuery.refetch(),
        inboxQuery.refetch(),
      ]);
      // While frozen, Refresh still updates the snapshot to "right now".
      // A failed inbox refetch keeps the frozen inbox items: the snapshot only
      // ever moves to newer data, never to a degraded picture (IS-14).
      if (frozen && projectsResult.isSuccess && projectsResult.data) {
        const projects = projectsResult.data;
        const dataAsOfNext = projectsResult.dataUpdatedAt;
        setSnapshot((current) => ({
          projects,
          inboxItems: inboxResult.isSuccess
            ? (inboxResult.data?.items ?? null)
            : (current?.inboxItems ?? null),
          dataAsOf: dataAsOfNext,
        }));
      }
    })();
  };

  const handleToggleFreeze = () => {
    if (frozen) {
      setFrozen(false);
      setSnapshot(null);
      void projectsQuery.refetch();
      void inboxQuery.refetch();
      return;
    }
    if (freezeDisabled) return;
    setSnapshot({ projects: effectiveProjects, inboxItems: effectiveInbox, dataAsOf });
    setFrozen(true);
  };

  const dismissBanner = (key: BoardBannerKey, token: number) => {
    setDismissedTokens((current) => ({ ...current, [key]: token }));
  };

  // The two page actions exist once; narrow layouts only relocate them.
  const pageControls = (
    <>
      <IconButton
        label="Refresh"
        title="Reload data"
        icon={<RefreshIcon />}
        loading={projectsQuery.isFetching}
        onClick={handleRefresh}
      />
      <IconButton
        label={frozen ? 'Resume live updates' : 'Pause live updates'}
        title={frozen ? 'Resume live updates' : 'Pause live updates'}
        icon={frozen ? <PlayIcon /> : <PauseIcon />}
        disabled={freezeDisabled}
        onClick={handleToggleFreeze}
      />
    </>
  );
  const controlsInLiveBar = narrowLayout && showData;

  return (
    <div className="board-page" data-motion={motion.reduced ? 'reduced' : undefined}>
      <PageHeader
        title="Board"
        subtitle="Live status of every project."
        actions={controlsInLiveBar ? undefined : pageControls}
      />

      {pageLoading ? null : (
        <BoardBanners
          projectsError={projectsQuery.isError ? projectsQuery.error : null}
          projectsHasData={hasProjectsData}
          projectsErrorUpdatedAt={projectsQuery.errorUpdatedAt}
          dataAsOf={dataAsOf}
          inboxError={inboxQuery.isError ? inboxQuery.error : null}
          inboxErrorUpdatedAt={inboxQuery.errorUpdatedAt}
          streamState={stream.state}
          streamSince={stream.since}
          dismissed={dismissedTokens}
          onDismiss={dismissBanner}
          onRetryProjects={() => void projectsQuery.refetch()}
          onRetryInbox={() => void inboxQuery.refetch()}
          onRetryStream={() => {
            stream.retry();
            void projectsQuery.refetch();
          }}
        />
      )}

      {showData ? (
        <BoardLiveBar
          stream={stream}
          dataAsOf={dataAsOf}
          frozen={frozen}
          motion={motion}
          announcement={announcement}
          controls={controlsInLiveBar ? pageControls : undefined}
        />
      ) : null}

      {showData ? (
        <BoardTiles
          counts={counts}
          inboxAvailable={effectiveInboxAvailable}
          selected={selectedBucket}
          firstPendingKind={firstPendingKind}
          onToggle={toggleBucket}
        />
      ) : null}

      {showData && !noProjects ? (
        <BoardToolbar
          search={search}
          onSearch={setSearch}
          onClearSearch={clearSearch}
          selected={selectedBucket}
          onClearFilter={clearFilter}
          showing={visible.length}
          total={projectTotal}
          filtered={filtered}
          inputRef={searchInputRef}
        />
      ) : null}

      {pageLoading ? (
        <Loading label="Loading board…" />
      ) : projectsFatal ? null : noProjects ? (
        <EmptyState
          title="No projects yet"
          action={
            <Link className="button primary" to="/projects">
              Open Projects
            </Link>
          }
        >
          <p>Projects appear here once they are created.</p>
        </EmptyState>
      ) : visible.length === 0 ? (
        <EmptyState
          title="No projects match"
          action={
            <button type="button" className="button primary" onClick={clearBoth}>
              Clear filters
            </button>
          }
        >
          <p>Try another status or clear the search.</p>
        </EmptyState>
      ) : (
        <BoardGroups
          groups={capped.groups}
          inboxAvailable={effectiveInboxAvailable}
          projectTotal={projectTotal}
          hiddenCount={capped.filteredCount - capped.renderedCount}
          onShowAll={() => setShowAll(true)}
        />
      )}
    </div>
  );
}
