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

const kindHints: Record<InboxItem['kind'], string> = {
  review_due: 'A review node is awaiting the owner. Open the node to Approve, Request changes, or Reject.',
  agent_question: 'The AI worker is waiting for your answer. Open the node to answer or stop the agent.',
  draft_ready: 'The AI worker produced a draft for an owner-submit node. Review it, edit if needed, then Submit.',
  node_failed: 'A node failed. Open it to inspect the reason and Retry if you want to continue.',
  missing_input: 'A running node is waiting for required inputs. Upload them under Files and it continues automatically.',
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
        subtitle="Owner to-dos across projects: reviews, agent questions, AI drafts, failures, and missing inputs. Items disappear automatically when the node state changes; there are no notifications or mentions."
      />
      <ErrorBanner message={inbox.error ? String((inbox.error as Error).message) : null} />
      {inbox.isLoading ? (
        <Loading label="Loading inbox…" />
      ) : items.length === 0 ? (
        <EmptyState title="Inbox is empty">
          <p>Nothing needs your attention. Start a project or wait for AI workers to produce drafts.</p>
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
                        {item.kind === 'agent_question' && item.questionPreview && (
                          <div className="muted small">
                            {item.questionPreview.length > 240
                              ? `${item.questionPreview.slice(0, 240)}…`
                              : item.questionPreview}
                          </div>
                        )}
                        <div className="muted small">
                          {kindHints[item.kind]}
                          {item.kind === 'review_due' && item.aiDraft ? ' An AI draft is available for this round.' : ''}
                        </div>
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
