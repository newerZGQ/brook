import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { OwnerConfirmation } from '@brook/contracts';
import { PendingConfirmationsCard } from '../src/pages/conversations/PendingConfirmationsCard';

function confirmation(overrides: Partial<OwnerConfirmation> = {}): OwnerConfirmation {
  return {
    schema: 'owner-confirmation/v1',
    id: 'confirm_abc',
    conversation_id: 'conv-12345678',
    tool: 'brook_trigger_delete',
    args_digest: 'a'.repeat(64),
    summary: 'Delete Trigger "daily-review" (revision 5)',
    status: 'pending',
    created_at: '2027-01-02T09:00:00.000Z',
    expires_at: '2027-01-02T09:15:00.000Z',
    decided_at: null,
    consumed_at: null,
    ...overrides,
  };
}

function renderCard(confirmations: OwnerConfirmation[], now: Date): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PendingConfirmationsCard
        conversationId="conv-12345678"
        confirmations={confirmations}
        now={now}
      />
    </QueryClientProvider>,
  );
}

describe('PendingConfirmationsCard (D-2)', () => {
  it('shows the destructive action the assistant is waiting on with Approve and Reject', () => {
    const html = renderCard([confirmation()], new Date('2027-01-02T09:05:00.000Z'));
    expect(html).toContain('Waiting for your confirmation');
    expect(html).toContain('brook_trigger_delete');
    expect(html).toContain('Delete Trigger &quot;daily-review&quot; (revision 5)');
    expect(html).toContain('Approve');
    expect(html).toContain('Reject');
    // Buttons carry a per-item accessible name so several pending items stay distinguishable.
    expect(html).toContain('aria-label="Approve brook_trigger_delete');
    expect(html).toContain('aria-label="Reject brook_trigger_delete');
    expect(html).not.toContain('disabled');
    expect(html).not.toContain('Expired');
    // The owner sees the summary, never the raw arguments digest or tool input.
    expect(html).not.toContain('a'.repeat(64));
    expect(html).toContain('aria-label="Pending confirmations"');
  });

  it('marks an already expired confirmation and disables its buttons', () => {
    const html = renderCard([confirmation()], new Date('2027-01-02T09:30:00.000Z'));
    expect(html).toContain('Expired');
    expect(html).toContain('disabled');
  });
});
