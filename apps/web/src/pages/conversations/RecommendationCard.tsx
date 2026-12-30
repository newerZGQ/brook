import { useState } from 'react';
import type { ConversationRecommendation } from '@brook/contracts';
import { errorMessage } from '../../api';
import { ErrorBanner } from '../../components';
import { useDismissRecommendation, useSetConversationTarget } from '../../hooks';
import { targetKindLabel } from './componentMeta';

const NEW_WORKFLOW_DRAFT =
  'None of the recommended targets fits. Please assemble a new Workflow or Blueprint for this need.';

export function RecommendationCard({
  conversationId,
  recommendation,
  compact = false,
  onPrefillComposer,
}: {
  conversationId: string;
  recommendation: ConversationRecommendation;
  compact?: boolean;
  onPrefillComposer?: (text: string) => void;
}) {
  const setTarget = useSetConversationTarget(conversationId);
  const dismiss = useDismissRecommendation(conversationId);
  const [error, setError] = useState<string | null>(null);
  const busy = setTarget.isPending || dismiss.isPending;

  const use = (candidate: ConversationRecommendation['candidates'][number]) => {
    setError(null);
    setTarget.mutate(
      {
        kind: candidate.kind,
        id: candidate.id,
        recommendationId: recommendation.id,
      },
      { onError: (err) => setError(errorMessage(err)) },
    );
  };

  const dismissRecommendation = () => {
    setError(null);
    dismiss.mutate(recommendation.id, {
      onError: (err) => setError(errorMessage(err)),
    });
  };

  const startNewWorkflow = async () => {
    setError(null);
    try {
      await dismiss.mutateAsync(recommendation.id);
      onPrefillComposer?.(NEW_WORKFLOW_DRAFT);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <section
      className={`recommendation-card${compact ? ' compact' : ''}`}
      aria-label="Recommended workflow"
    >
      <div className="recommendation-card-head">
        <h3>Recommended for this request</h3>
        {recommendation.note ? (
          <span className="muted small">{recommendation.note}</span>
        ) : null}
      </div>
      <ol className="recommendation-candidates">
        {recommendation.candidates.map((candidate, index) => {
          const missing = candidate.entry_inputs.filter((input) => input.required);
          return (
            <li
              key={`${candidate.kind}-${candidate.id}`}
              className={`recommendation-candidate${index === 0 ? ' primary' : ''}`}
            >
              <div className="recommendation-candidate-head">
                <span className="badge badge-kind">{targetKindLabel(candidate.kind)}</span>
                <strong>{candidate.name}</strong>
                <span className="muted small">rev {candidate.revision}</span>
                {index === 0 ? <span className="badge status-running">Primary</span> : null}
              </div>
              <p className="recommendation-reason">{candidate.reason}</p>
              {missing.length > 0 ? (
                <p className="muted small">
                  Required inputs: {missing.map((input) => input.path).join(', ')}
                </p>
              ) : null}
              <div className="recommendation-candidate-actions">
                <button
                  type="button"
                  className="button small primary"
                  disabled={busy}
                  onClick={() => use(candidate)}
                >
                  Use
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="recommendation-card-actions">
        <button
          type="button"
          className="button small"
          disabled={busy}
          onClick={dismissRecommendation}
        >
          Dismiss
        </button>
        <button
          type="button"
          className="button small"
          disabled={busy}
          onClick={() => void startNewWorkflow()}
        >
          New workflow
        </button>
      </div>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
    </section>
  );
}
