import { Link } from 'react-router-dom';
import { agentStatusLabels, type InboxItemKind } from '@brook/contracts';
import { ProjectStatusBadge } from '../../components';
import {
  ActionIcon,
  ChevronRightIcon,
  FailedIcon,
  GateIcon,
  QuestionIcon,
  ScheduleIcon,
  StatusIcon,
} from '../../icons';
import {
  metaParts,
  statusLineText,
  statusLineTitle,
  waitingTitle,
  type BoardRowModel,
} from './boardDerive';

function KindGlyph({ kind }: { kind: InboxItemKind | null }) {
  switch (kind) {
    case 'agent_question':
      return <QuestionIcon size={14} className="board-kind-glyph" />;
    case 'owner_action_required':
      return <ActionIcon size={14} className="board-kind-glyph" />;
    case 'review_due':
    case 'draft_ready':
    case 'owner_work_required':
    case 'gate_blocked':
      return <GateIcon size={14} className="board-kind-glyph" />;
    case 'waiting_for_worker':
      return <ScheduleIcon size={14} className="board-kind-glyph" />;
    case 'agent_failed':
    default:
      return <FailedIcon size={14} className="board-kind-glyph" />;
  }
}

export interface BoardRowProps {
  row: BoardRowModel;
  inboxAvailable: boolean;
}

/**
 * One project per row; the whole row is a single <Link> wrapping four fixed
 * slots (identity / statusLine / meta / trailing). No nested controls.
 */
export function BoardRow({ row, inboxAvailable }: BoardRowProps) {
  const statusTitle = statusLineTitle(row);
  return (
    <li className="board-row" data-bucket={row.bucket}>
      <Link className="board-row-link" to={`/projects/${row.project.id}`}>
        <span className="board-slot board-slot-identity">
          <StatusIcon
            status={row.project.status}
            className="board-status-icon"
            label={agentStatusLabels[row.project.status]}
          />
          <span className="board-row-name">{row.project.name}</span>
          <ProjectStatusBadge status={row.project.status} icon={false} />
        </span>
        <span className="board-slot board-slot-status" title={statusTitle}>
          {statusLineText(row, inboxAvailable)}
        </span>
        <span className="board-slot board-slot-meta">
          {metaParts(row).map((part) => (
            <span key={part.key} className="board-meta-part" title={part.title}>
              {part.text}
            </span>
          ))}
        </span>
        <span className="board-slot board-slot-trailing">
          {row.pendingCount > 0 ? (
            <span className="badge board-waiting" title={waitingTitle(row)}>
              <KindGlyph kind={row.dominantKind} />
              {row.pendingCount} waiting
            </span>
          ) : null}
          <ChevronRightIcon size={14} className="board-row-chevron" />
        </span>
      </Link>
    </li>
  );
}
