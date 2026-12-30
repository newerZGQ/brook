import { Link } from 'react-router-dom';
import type { ComponentDetail as ComponentDetailData } from '@brook/contracts';
import { componentEditorPath, componentEntityLabel } from './componentMeta';

function ValidationIssues({
  validation,
}: {
  validation: { valid: boolean; errors: Array<{ code: string; message: string }>; warnings: Array<{ code: string; message: string }> };
}) {
  if (validation.errors.length === 0 && validation.warnings.length === 0) return null;
  return (
    <div className="component-issues">
      {validation.errors.length > 0 ? (
        <>
          <div className="muted small">Errors</div>
          <ul>
            {validation.errors.map((issue, index) => (
              <li key={`err-${index}`}>
                <code>{issue.code}</code> {issue.message}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {validation.warnings.length > 0 ? (
        <>
          <div className="muted small">Warnings</div>
          <ul>
            {validation.warnings.map((issue, index) => (
              <li key={`warn-${index}`}>
                <code>{issue.code}</code> {issue.message}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

export function ComponentDetail({
  detail,
  onUseInNewConversation,
  using,
}: {
  detail: ComponentDetailData;
  onUseInNewConversation?: () => void;
  using?: boolean;
}) {
  const editorPath = componentEditorPath(detail.type, detail.id);
  const canUseInNewConversation =
    (detail.type === 'workflow' || detail.type === 'blueprint') &&
    detail.validation.valid &&
    !!onUseInNewConversation;

  return (
    <div className="component-detail" aria-label="Component detail">
      <div className="component-detail-head">
        <span className="badge badge-kind">{componentEntityLabel(detail.type)}</span>
        <strong>{detail.name}</strong>
        <span className="muted small">{detail.id}</span>
      </div>
      <div className="component-detail-actions">
        <Link className="button small" to={editorPath}>
          Open in editor
        </Link>
        {canUseInNewConversation ? (
          <button
            type="button"
            className="button small primary"
            disabled={using}
            onClick={onUseInNewConversation}
          >
            {using ? 'Starting…' : 'Use in new conversation'}
          </button>
        ) : null}
      </div>

      <dl className="component-fields">
        {detail.type === 'blueprint' ? (
          <>
            <dt>Revision</dt>
            <dd>{detail.revision}</dd>
            <dt>Status</dt>
            <dd>
              <span className={`badge ${detail.validation.valid ? 'status-passed' : 'status-failed'}`}>
                {detail.validation.valid ? 'Valid' : 'Invalid'}
              </span>
            </dd>
            <dt>Workflows</dt>
            <dd>{detail.workflowCount}</dd>
            {detail.description ? (
              <>
                <dt>Description</dt>
                <dd>{detail.description}</dd>
              </>
            ) : null}
          </>
        ) : null}

        {detail.type === 'workflow' ? (
          <>
            <dt>Revision</dt>
            <dd>{detail.revision}</dd>
            <dt>Status</dt>
            <dd>
              <span className={`badge ${detail.validation.valid ? 'status-passed' : 'status-failed'}`}>
                {detail.validation.valid ? 'Valid' : 'Invalid'}
              </span>
            </dd>
            <dt>Agents</dt>
            <dd>{detail.agentCount}</dd>
            <dt>Loops</dt>
            <dd>{detail.loopCount}</dd>
            <dt>Used by blueprints</dt>
            <dd>{detail.usedByBlueprints}</dd>
            {detail.description ? (
              <>
                <dt>Description</dt>
                <dd>{detail.description}</dd>
              </>
            ) : null}
          </>
        ) : null}

        {detail.type === 'agent' ? (
          <>
            <dt>Revision</dt>
            <dd>{detail.revision}</dd>
            <dt>Status</dt>
            <dd>
              <span className={`badge ${detail.valid ? 'status-passed' : 'status-failed'}`}>
                {detail.valid ? 'Valid' : 'Invalid'}
              </span>
            </dd>
            <dt>Pass method</dt>
            <dd>{detail.pass_method}</dd>
            <dt>Used by workflows</dt>
            <dd>{detail.usedByWorkflows ?? 0}</dd>
            {detail.description ? (
              <>
                <dt>Description</dt>
                <dd>{detail.description}</dd>
              </>
            ) : null}
            {detail.ai ? (
              <>
                <dt>AI</dt>
                <dd>
                  <code>{detail.ai.prompt}</code>
                </dd>
              </>
            ) : null}
          </>
        ) : null}

        {detail.type === 'skill' ? (
          <>
            <dt>Revision</dt>
            <dd>{detail.revision}</dd>
            <dt>Instructions</dt>
            <dd>{detail.instructionsBytes} bytes</dd>
            <dt>Used by agents</dt>
            <dd>{detail.usedByAgents}</dd>
            {detail.description ? (
              <>
                <dt>Description</dt>
                <dd>{detail.description}</dd>
              </>
            ) : null}
          </>
        ) : null}

        {detail.type === 'mcp' ? (
          <>
            <dt>Revision</dt>
            <dd>{detail.revision}</dd>
            <dt>Transport</dt>
            <dd>{detail.transport}</dd>
            <dt>Env keys</dt>
            <dd>{detail.envKeys.length > 0 ? detail.envKeys.join(', ') : '—'}</dd>
            <dt>Used by agents</dt>
            <dd>{detail.usedByAgents}</dd>
            {detail.description ? (
              <>
                <dt>Description</dt>
                <dd>{detail.description}</dd>
              </>
            ) : null}
          </>
        ) : null}

        {detail.type === 'context' ? (
          <>
            <dt>Paths</dt>
            <dd>
              {detail.paths.length === 0 ? (
                '—'
              ) : (
                <ul className="component-path-list">
                  {detail.paths.map((entry) => (
                    <li key={entry.path}>
                      <code>{entry.path}</code> <span className="muted small">{entry.access}</span>
                      {entry.desc ? <span className="muted small"> — {entry.desc}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
            <dt>App data dir</dt>
            <dd>
              <code>{detail.appDataDir}</code>
            </dd>
            <dt>Prompt</dt>
            <dd>
              <details>
                <summary className="muted small">
                  {detail.prompt ? `${detail.prompt.slice(0, 80)}${detail.prompt.length > 80 ? '…' : ''}` : '(empty)'}
                </summary>
                <pre>{detail.prompt || '(empty)'}</pre>
              </details>
            </dd>
          </>
        ) : null}

        {detail.type === 'worker' ? (
          <>
            <dt>Status</dt>
            <dd>
              <span className={`badge ${detail.online ? 'status-passed' : 'status-not_run'}`}>
                {detail.online ? 'Online' : 'Offline'}
              </span>
            </dd>
            <dt>Instances</dt>
            <dd>
              {detail.instances.length === 0 ? (
                '—'
              ) : (
                <ul className="component-instance-list">
                  {detail.instances.map((instance) => (
                    <li key={instance.id}>
                      <code>{instance.id}</code>{' '}
                      <span className={`badge ${instance.online ? 'status-passed' : 'status-not_run'}`}>
                        {instance.online ? 'online' : 'offline'}
                      </span>{' '}
                      <span className="muted small">
                        concurrency {instance.concurrency}
                        {instance.local ? ' · local' : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </>
        ) : null}
      </dl>

      {(detail.type === 'blueprint' ||
        detail.type === 'workflow' ||
        detail.type === 'agent') && (
        <ValidationIssues validation={detail.validation} />
      )}
    </div>
  );
}
