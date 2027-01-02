import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OwnerConfirmation, OwnerConfirmationDecision } from '@brook/contracts';
import { api, errorMessage } from '../../api';
import { ErrorBanner, formatDateTime } from '../../components';

/**
 * Owner side of the destructive-action confirmation (D-2): the assistant
 * cannot apply such a tool call until the owner approves it here. Approving
 * unlocks exactly one repetition of the same call, then the approval expires.
 */
export function PendingConfirmationsCard({
  conversationId,
  confirmations,
  now,
}: {
  conversationId: string;
  confirmations: OwnerConfirmation[];
  /** Clock override for deterministic rendering; defaults to the current time. */
  now?: Date;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (input: { confirmationId: string; decision: OwnerConfirmationDecision }) =>
      api<{ confirmation: OwnerConfirmation }>(
        `/api/conversations/${encodeURIComponent(conversationId)}/confirmations/${encodeURIComponent(
          input.confirmationId,
        )}/decision`,
        { method: 'POST', body: { decision: input.decision } },
      ),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const nowMs = (now ?? new Date()).getTime();
  const submittingId = decide.isPending ? decide.variables?.confirmationId : undefined;

  return (
    <section className="confirmation-card" aria-label="Pending confirmations">
      <div className="confirmation-card-head">
        <h3>Waiting for your confirmation</h3>
        <span className="muted small">
          The assistant paused these destructive actions. Nothing changes until you approve.
        </span>
      </div>
      <ul className="confirmation-list">
        {confirmations.map((confirmation) => {
          const expiresMs = Date.parse(confirmation.expires_at);
          const expired = !Number.isFinite(expiresMs) || expiresMs <= nowMs;
          const busy = submittingId === confirmation.id;
          return (
            <li
              key={confirmation.id}
              className="confirmation-item"
              aria-label={`${confirmation.tool}: ${confirmation.summary}`}
            >
              <div className="confirmation-item-head">
                <span className="badge badge-kind">{confirmation.tool}</span>
                <strong>{confirmation.summary}</strong>
                {expired ? <span className="badge">Expired</span> : null}
              </div>
              <p className="muted small">Expires {formatDateTime(confirmation.expires_at)}</p>
              <div className="confirmation-item-actions">
                <button
                  type="button"
                  className="button small primary"
                  aria-label={`Approve ${confirmation.tool}: ${confirmation.summary}`}
                  disabled={expired || busy}
                  onClick={() =>
                    decide.mutate({ confirmationId: confirmation.id, decision: 'approve' })
                  }
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="button small"
                  aria-label={`Reject ${confirmation.tool}: ${confirmation.summary}`}
                  disabled={expired || busy}
                  onClick={() =>
                    decide.mutate({ confirmationId: confirmation.id, decision: 'reject' })
                  }
                >
                  Reject
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
    </section>
  );
}
