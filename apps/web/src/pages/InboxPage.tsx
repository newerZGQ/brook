import { Link } from 'react-router-dom';
import { useInbox } from '../hooks';
import { EmptyState, ErrorBanner, Loading, PageHeader } from '../components';
import type { InboxItem } from '@brook/contracts';

const kindLabels: Record<InboxItem['kind'], string> = {
  review_due: 'Review due',
  agent_question: 'Agent question',
  draft_ready: 'AI draft ready',
  node_failed: 'Node failed',
  missing_input: 'Missing input',
};

export function InboxPage() {
  const inbox = useInbox();
  const items = inbox.data?.items ?? [];
  const groups = new Map<string, InboxItem[]>();
  for (const item of items) {
    const list = groups.get(item.projectId) ?? [];
    list.push(item);
    groups.set(item.projectId, list);
  }
  return (
    <div>
      <PageHeader
        title="Inbox"
        subtitle="Items that need your attention across projects."
      />
      <ErrorBanner message={inbox.error ? String((inbox.error as Error).message) : null} />
      {inbox.isLoading ? (
        <Loading label="Loading inbox…" />
      ) : items.length === 0 ? (
        <EmptyState title="Inbox is empty">
          <p>Nothing needs your attention right now.</p>
        </EmptyState>
      ) : (
        <div className="inbox-groups">
          {[...groups.entries()].map(([projectId, projectItems]) => (
            <div className="card" key={projectId}>
              <div className="card-head">
                <h2>{projectItems[0]?.projectName ?? projectId}</h2>
                <Link to={`/projects/${projectId}`} className="small">
                  Open project →
                </Link>
              </div>
              <ul className="inbox-list">
                {projectItems.map((item) => (
                  <li key={item.id}>
                    <Link to={`/projects/${projectId}/nodes/${item.nodeId}`} className="inbox-row">
                      <div>
                        <div className="inbox-kind">
                          <span className={`pill kind-${item.kind}`}>{kindLabels[item.kind]}</span>
                        </div>
                        <div className="inbox-title">{item.nodeTitle}</div>
                        {item.kind === 'review_due' && item.aiDraft && (
                          <div className="muted small">AI draft available</div>
                        )}
                        {item.kind === 'agent_question' && item.questionPreview && (
                          <div className="muted small">
                            {item.questionPreview.length > 240
                              ? `${item.questionPreview.slice(0, 240)}…`
                            : item.questionPreview}
                          </div>
                        )}
                      </div>
                      <div className="muted small">Round {item.round}</div>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
