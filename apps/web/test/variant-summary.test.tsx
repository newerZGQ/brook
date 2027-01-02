import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type {
  ValidationResult,
  WorkflowVariantDiff,
  WorkflowVariantSummary,
} from '@brook/contracts';
import {
  SaveVariantButton,
  VariantBadge,
  VariantDiffDetails,
  VariantDiffPanel,
  VariantSection,
  variantBadgeText,
  variantSavePayload,
} from '../src/variant-summary';

const VALID: ValidationResult = { valid: true, errors: [], warnings: [] };

function diff(overrides: Partial<WorkflowVariantDiff> = {}): WorkflowVariantDiff {
  return {
    summary: '+1 节点 prd-from-code；coordinator.prompt 已改',
    added_agents: ['prd-from-code'],
    removed_agents: [],
    added_edges: [{ from: 'draft', to: 'prd-from-code' }],
    removed_edges: [],
    changed_agents: [],
    added_agents_overrides: [],
    coordinator_fields: ['prompt'],
    loop_fields: [],
    worker_changed: false,
    description_changed: false,
    gate_affected: false,
    cache_affected: false,
    ...overrides,
  };
}

function variant(
  overrides: Partial<WorkflowVariantSummary> = {},
): WorkflowVariantSummary {
  return {
    id: 'var-1234abcd',
    base: { id: 'quick-feature', name: 'quick-feature', revision: 5 },
    summary: '+1 节点 prd-from-code',
    gate_affected: false,
    status: 'draft',
    created_at: '2027-01-01T08:00:00.000Z',
    updated_at: '2027-01-01T08:00:00.000Z',
    ...overrides,
  };
}

/** Prefill `['conversation', conversationId, 'variants']` (or leave it pending). */
function variantsClient(
  conversationId: string,
  variants?: WorkflowVariantSummary[],
): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });
  if (variants) {
    client.setQueryData(['conversation', conversationId, 'variants'], {
      conversation_id: conversationId,
      variants,
    });
  }
  return client;
}

function renderWithClient(client: QueryClient, node: ReactNode): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

describe('variantBadgeText / VariantBadge (AC-32 / AC-34 / AC-35)', () => {
  it('renders the base name and revision', () => {
    expect(variantBadgeText({ name: 'quick-feature', revision: 5 })).toBe(
      'Temporary variant (based on quick-feature r5)',
    );
    expect(variantBadgeText({ name: 'quick-feature', revision: 5 }, false, 6)).toBe(
      'Temporary variant (based on quick-feature r5)',
    );
    const html = renderToStaticMarkup(
      <VariantBadge base={{ name: 'quick-feature', revision: 5 }} />,
    );
    expect(html).toContain('badge variant-badge');
    expect(html).toContain('Temporary variant (based on quick-feature r5)');
    expect(html).not.toContain('base updated to');
  });

  it('appends the base drift hint only when outdated', () => {
    expect(variantBadgeText({ name: 'quick-feature', revision: 5 }, true, 6)).toBe(
      'Temporary variant (based on quick-feature r5) · base updated to r6',
    );
    expect(variantBadgeText({ name: 'quick-feature', revision: 5 }, true, null)).toBe(
      'Temporary variant (based on quick-feature r5) · base updated to r?',
    );
    const html = renderToStaticMarkup(
      <VariantBadge
        base={{ name: 'quick-feature', revision: 5 }}
        outdated
        currentRevision={6}
      />,
    );
    expect(html).toContain(
      'Temporary variant (based on quick-feature r5) · base updated to r6',
    );
  });
});

describe('VariantDiffPanel / VariantDiffDetails (AC-32 / AC-39)', () => {
  it('always shows the title and the one-line summary, collapsed by default', () => {
    const html = renderToStaticMarkup(
      <VariantDiffPanel diff={diff()} validation={VALID} gateAffected={false} />,
    );
    expect(html).toContain('Difference from base');
    expect(html).toContain('+1 节点 prd-from-code；coordinator.prompt 已改');
    expect(html).toContain('aria-expanded="false"');
    // The details list is collapsed: none of its rows are rendered yet.
    expect(html).not.toContain('Added agents:');
    expect(html).not.toContain('Gate / pass changed');
  });

  it('marks gate / pass changes when the variant is gate_affected', () => {
    const gated = renderToStaticMarkup(
      <VariantDiffPanel
        diff={diff({ gate_affected: true })}
        validation={VALID}
        gateAffected
      />,
    );
    expect(gated).toContain('Gate / pass changed');
    expect(gated).toContain('badge variant-gate-warning');
    // CR-21: the explanation is exposed outside the `title` attribute.
    expect(gated).toContain(
      'aria-label="Gate / pass changed — This variant changes gate / pass / loop semantics"',
    );
    expect(
      renderToStaticMarkup(
        <VariantDiffPanel diff={diff()} validation={VALID} gateAffected={false} />,
      ),
    ).not.toContain('Gate / pass changed');
  });

  it('points the toggle at the details container', () => {
    const html = renderToStaticMarkup(
      <VariantDiffPanel diff={diff()} validation={VALID} gateAffected={false} />,
    );
    const controls = html.match(/aria-controls="([^"]+)"/);
    expect(controls?.[1]).toBeTruthy();
    expect(html).toContain(`<div id="${controls?.[1]}"></div>`);
  });

  it('lists the changed fields in the expanded details', () => {
    const html = renderToStaticMarkup(
      <VariantDiffDetails
        diff={diff({
          changed_agents: [{ agent_id: 'intake', fields: ['pass_method', 'ai.prompt'] }],
          loop_fields: ['count'],
          worker_changed: true,
        })}
        validation={{
          valid: false,
          errors: [{ code: 'agent_ref_missing', message: 'missing' } as never],
          warnings: [],
        }}
      />,
    );
    expect(html).toContain('Added agents: prd-from-code');
    expect(html).toContain('Removed agents: none');
    expect(html).toContain('Added edges: draft → prd-from-code');
    expect(html).toContain('Changed agents: intake (pass_method, ai.prompt)');
    expect(html).toContain('Coordinator fields: prompt');
    expect(html).toContain('Loop fields: count');
    expect(html).toContain('Worker changed: yes');
    expect(html).toContain('Validation: invalid · 1 error(s) · 0 warning(s)');
  });

  it('renders the added-agent-overrides row only when there are overrides (R-14)', () => {
    const withoutOverrides = renderToStaticMarkup(
      <VariantDiffDetails diff={diff()} validation={VALID} />,
    );
    expect(withoutOverrides).not.toContain('Added agent overrides');

    const withOverrides = renderToStaticMarkup(
      <VariantDiffDetails
        diff={diff({
          added_agents_overrides: [{ agent_id: 'prd-from-code', fields: ['pass_method'] }],
          gate_affected: true,
        })}
        validation={VALID}
      />,
    );
    expect(withOverrides).toContain(
      'Added agent overrides: prd-from-code (pass_method)',
    );
  });
});

describe('SaveVariantButton states (AC-32 / AC-33 / AC-36)', () => {
  const CONV = 'conv-variant0001';
  const BASE = { name: 'quick-feature', revision: 5 };

  it('offers the save button for a draft variant', () => {
    const client = variantsClient(CONV, [variant()]);
    client.setQueryData(['workflows'], []);
    const html = renderWithClient(
      client,
      <SaveVariantButton conversationId={CONV} variantId="var-1234abcd" baseRef={BASE} />,
    );
    expect(html).toContain('Save as new workflow');
    expect(html).toMatch(/<button type="button" class="button small primary">Save as new workflow<\/button>/);
    expect(html).not.toContain('Saved as');
    expect(html).not.toContain('Variant definition was in a deleted conversation');
  });

  it('keeps the save button disabled until the workflow list has loaded (CR-19)', () => {
    // `/api/workflows` not returned yet: the prefilled name would be a guess.
    const client = variantsClient(CONV, [variant()]);
    const html = renderWithClient(
      client,
      <SaveVariantButton conversationId={CONV} variantId="var-1234abcd" baseRef={BASE} />,
    );
    expect(html).toMatch(
      /<button type="button" class="button small primary" disabled="">Save as new workflow<\/button>/,
    );
  });

  it('shows "Saved as … r1" and disables the button once saved', () => {
    const client = variantsClient(CONV, [
      variant({
        status: 'saved',
        saved_workflow: {
          id: 'quick-feature-variant',
          name: 'quick-feature (variant)',
          revision: 1,
        },
      }),
    ]);
    const html = renderWithClient(
      client,
      <SaveVariantButton conversationId={CONV} variantId="var-1234abcd" baseRef={BASE} />,
    );
    expect(html).toContain('Saved as quick-feature (variant) r1');
    expect(html).toMatch(/disabled[^>]*>Saved as quick-feature \(variant\) r1</);
    expect(html).not.toContain('Save as new workflow');
  });

  it('disables the button with the reason when the variant is gone (deleted conversation)', () => {
    const client = variantsClient(CONV, []);
    const html = renderWithClient(
      client,
      <SaveVariantButton conversationId={CONV} variantId="var-1234abcd" baseRef={BASE} />,
    );
    expect(html).toContain('disabled');
    expect(html).toContain('Save as new workflow');
    expect(html).toContain('Variant definition was in a deleted conversation');
    expect(html).toContain('title="Variant definition was in a deleted conversation"');
    expect(html).toContain(
      'aria-label="Save as new workflow — Variant definition was in a deleted conversation"',
    );
    expect(html).not.toContain('button small primary');
  });

  it('disables the button with the same reason when the variant id is not in the conversation', () => {
    // The project points at a variant that was discarded / lives in another conversation.
    const client = variantsClient(CONV, [variant({ id: 'var-9999zzzz' })]);
    const html = renderWithClient(
      client,
      <SaveVariantButton conversationId={CONV} variantId="var-1234abcd" baseRef={BASE} />,
    );
    expect(html).toContain('Save as new workflow');
    expect(html).toContain('Variant definition was in a deleted conversation');
    expect(html).toContain('title="Variant definition was in a deleted conversation"');
    expect(html).not.toContain('button small primary');
  });

  it('stays disabled while the variants are still loading', () => {
    const client = variantsClient(CONV);
    const html = renderWithClient(
      client,
      <SaveVariantButton conversationId={CONV} variantId="var-1234abcd" baseRef={BASE} />,
    );
    expect(html).toMatch(
      /<button type="button" class="button small" disabled="">Save as new workflow<\/button>/,
    );
    expect(html).not.toContain('Variant definition was in a deleted conversation');
  });
});

describe('VariantSection conversation panel cards (AC-35)', () => {
  const CONV = 'conv-variant0002';

  it('renders nothing when the conversation has no variants', () => {
    const client = variantsClient(CONV, []);
    expect(renderWithClient(client, <VariantSection conversationId={CONV} />)).toBe('');
    const pending = variantsClient(CONV);
    expect(renderWithClient(pending, <VariantSection conversationId={CONV} />)).toBe('');
  });

  it('renders one card per variant with the badge, summary and save control', () => {
    const client = variantsClient(CONV, [
      variant(),
      variant({
        id: 'var-5678efgh',
        summary: '+1 节点 prd-from-code；门禁：已变化（prd-from-code.pass_method）',
        gate_affected: true,
      }),
    ]);
    const html = renderWithClient(client, <VariantSection conversationId={CONV} />);
    expect(html.match(/variant-card card/g)).toHaveLength(2);
    expect(html).toContain('Temporary variant (based on quick-feature r5)');
    expect(html).toContain('+1 节点 prd-from-code');
    expect(html).toContain('Gate / pass changed');
    expect(html).toContain(
      'aria-label="Gate / pass changed — This variant changes gate / pass / loop semantics"',
    );
    expect(html).toContain('Save as new workflow');
  });

  it('shows the saved state for a saved variant card', () => {
    const client = variantsClient(CONV, [
      variant({
        status: 'saved',
        saved_workflow: {
          id: 'quick-feature-variant',
          name: 'quick-feature (variant)',
          revision: 1,
        },
      }),
    ]);
    const html = renderWithClient(client, <VariantSection conversationId={CONV} />);
    expect(html).toContain('Saved as quick-feature (variant) r1');
    expect(html).not.toContain('Save as new workflow');
  });
});

describe('variantSavePayload (CR-19)', () => {
  it('sends the prefilled name only when the library list loaded or the name was edited', () => {
    expect(
      variantSavePayload('var-1234abcd', ' quick-feature (variant) ', {
        nameEdited: false,
        workflowsLoaded: true,
      }),
    ).toEqual({ variantId: 'var-1234abcd', name: 'quick-feature (variant)' });
    expect(
      variantSavePayload('var-1234abcd', 'custom', {
        nameEdited: true,
        workflowsLoaded: false,
      }),
    ).toEqual({ variantId: 'var-1234abcd', name: 'custom' });
    // Library list not loaded and the operator kept the prefilled name: let the
    // server pick `nextVariantName` instead of sending a colliding guess.
    expect(
      variantSavePayload('var-1234abcd', 'quick-feature (variant)', {
        nameEdited: false,
        workflowsLoaded: false,
      }),
    ).toEqual({ variantId: 'var-1234abcd' });
    expect(
      variantSavePayload('var-1234abcd', '   ', {
        nameEdited: true,
        workflowsLoaded: true,
      }),
    ).toEqual({ variantId: 'var-1234abcd' });
  });
});
