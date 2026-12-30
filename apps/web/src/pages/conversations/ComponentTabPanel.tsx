import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ComponentSummary, ComponentType } from '@brook/contracts';
import { api, errorMessage } from '../../api';
import { EmptyState, ErrorBanner, Loading } from '../../components';
import { useComponent, useComponents, useCreateConversation } from '../../hooks';
import { ComponentDetail } from './ComponentDetail';
import {
  COMPONENT_TAB_LABELS,
  COMPONENT_TAB_ORDER,
  componentEntityLabel,
} from './componentMeta';

function usageLabel(component: ComponentSummary): string | null {
  switch (component.type) {
    case 'blueprint':
      return component.description ?? null;
    case 'workflow':
      return component.usedByBlueprints > 0
        ? `Used by ${component.usedByBlueprints} blueprint${component.usedByBlueprints === 1 ? '' : 's'}`
        : null;
    case 'agent':
      return component.usedByWorkflows
        ? `Used by ${component.usedByWorkflows} workflow${component.usedByWorkflows === 1 ? '' : 's'}`
        : null;
    case 'skill':
    case 'mcp':
      return component.usedByAgents > 0
        ? `Used by ${component.usedByAgents} agent${component.usedByAgents === 1 ? '' : 's'}`
        : null;
    default:
      return null;
  }
}

export function ComponentTabPanel({
  componentTab,
  onComponentTab,
}: {
  componentTab: ComponentType;
  onComponentTab: (type: ComponentType) => void;
}) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(filter.trim()), 300);
    return () => window.clearTimeout(handle);
  }, [filter]);

  useEffect(() => {
    setSelectedId(null);
  }, [componentTab, debounced]);

  const listQuery = useComponents(debounced ? { q: debounced } : undefined);
  const detailQuery = useComponent(componentTab, selectedId);
  const createConversation = useCreateConversation();

  const all = listQuery.data?.components ?? [];
  const items = all.filter((component) => component.type === componentTab);

  const useInNewConversation = async (kind: 'workflow' | 'blueprint', id: string) => {
    setActionError(null);
    try {
      const created = await createConversation.mutateAsync();
      let notice: string | undefined;
      try {
        await api(`/api/conversations/${encodeURIComponent(created.id)}/target`, {
          method: 'POST',
          body: { kind, id, source: 'component' },
        });
      } catch (err) {
        notice = `Could not bind the target: ${errorMessage(err)}`;
      }
      navigate(`/conversations/${encodeURIComponent(created.id)}`, {
        state: notice ? { notice } : undefined,
      });
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  return (
    <div className="component-tab-panel">
      <div className="component-tabs" role="tablist" aria-label="Component types">
        {COMPONENT_TAB_ORDER.map((type) => (
          <button
            key={type}
            type="button"
            role="tab"
            id={`component-tab-${type}`}
            aria-selected={componentTab === type}
            aria-controls="component-tabpanel"
            className={`component-tab${componentTab === type ? ' active' : ''}`}
            onClick={() => onComponentTab(type)}
          >
            {COMPONENT_TAB_LABELS[type]}
          </button>
        ))}
      </div>

      <div
        id="component-tabpanel"
        role="tabpanel"
        aria-labelledby={`component-tab-${componentTab}`}
        className="component-tab-panel-body"
      >
        <label className="component-filter">
          <span className="muted small">Filter {COMPONENT_TAB_LABELS[componentTab]} components</span>
          <input
            type="search"
            aria-label="Filter components"
            placeholder="id, name or description…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>

        <ErrorBanner message={actionError} onDismiss={() => setActionError(null)} />

        {listQuery.isError ? (
          <ErrorBanner message={errorMessage(listQuery.error)} />
        ) : listQuery.isLoading ? (
          <Loading label="Loading components…" />
        ) : items.length === 0 ? (
          <EmptyState title={`No ${componentEntityLabel(componentTab)} components`}>
            <p>
              {debounced
                ? 'No component matches the current filter.'
                : 'Nothing is defined in this library yet.'}
            </p>
          </EmptyState>
        ) : (
          <ul className="component-list" aria-label={`${COMPONENT_TAB_LABELS[componentTab]} components`}>
            {items.map((component) => {
              const usage = usageLabel(component);
              const invalid = 'valid' in component && component.valid === false;
              return (
                <li key={component.id}>
                  <button
                    type="button"
                    className={`component-row${selectedId === component.id ? ' selected' : ''}`}
                    aria-pressed={selectedId === component.id}
                    onClick={() =>
                      setSelectedId(selectedId === component.id ? null : component.id)
                    }
                  >
                    <span className="component-row-head">
                      <strong>{component.name}</strong>
                      {'revision' in component && component.revision ? (
                        <span className="muted small">rev {component.revision}</span>
                      ) : null}
                      {invalid ? <span className="badge status-failed">Invalid</span> : null}
                      {component.type === 'worker' ? (
                        <span className={`badge ${component.online ? 'status-passed' : 'status-not_run'}`}>
                          {component.online ? 'Online' : 'Offline'}
                        </span>
                      ) : null}
                    </span>
                    {'description' in component && component.description ? (
                      <span className="muted small component-row-desc">
                        {component.description}
                      </span>
                    ) : null}
                    {usage ? <span className="muted small">{usage}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {selectedId ? (
          <div className="component-detail-wrap">
            {detailQuery.isLoading ? (
              <Loading label="Loading component…" />
            ) : detailQuery.isError ? (
              <ErrorBanner message={errorMessage(detailQuery.error)} />
            ) : detailQuery.data ? (
              <ComponentDetail
                detail={detailQuery.data}
                using={createConversation.isPending}
                onUseInNewConversation={
                  detailQuery.data.type === 'workflow' ||
                  detailQuery.data.type === 'blueprint'
                    ? () =>
                        void useInNewConversation(
                          detailQuery.data!.type as 'workflow' | 'blueprint',
                          detailQuery.data!.id,
                        )
                    : undefined
                }
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
