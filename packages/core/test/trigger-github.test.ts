import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GitHubTriggerIngress,
  evaluateGitHubFilters,
  summarizeGitHubPayload,
  verifyGitHubSignature,
} from '../src/trigger-github.js';
import { githubKind, hasNestedQuantifiedGroup } from '../src/trigger-kinds.js';
import type { GithubEventSummary } from '../src/trigger-runner.js';
import type { GithubTriggerConfig } from '@brook/contracts';

const SECRET = 'top-secret';

function sign(body: string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function summary(overrides: Partial<GithubEventSummary> = {}): GithubEventSummary {
  return {
    delivery_id: 'delivery-1',
    event: 'pull_request',
    action: 'opened',
    repository: 'acme/payments',
    sender: 'octocat',
    title: 'Add refund webhook',
    body_excerpt: 'Adds a refund webhook and tests.',
    url: 'https://github.com/acme/payments/pull/123',
    number: 123,
    labels: ['needs-review'],
    base_branch: 'main',
    head_branch: 'feature/refunds',
    is_draft: false,
    is_merged: false,
    ...overrides,
  };
}

function githubConfig(overrides: Partial<GithubTriggerConfig> = {}): GithubTriggerConfig {
  return {
    repository: 'acme/payments',
    event: 'pull_request',
    action: null,
    filters: [],
    overlap: 'skip',
    max_runs_per_hour: null,
    ...overrides,
  };
}

describe('verifyGitHubSignature', () => {
  it('accepts a matching sha256 signature and rejects everything else', () => {
    const body = Buffer.from('{"action":"opened"}');
    expect(verifyGitHubSignature(body, sign(body.toString()), SECRET)).toBe(true);
    expect(verifyGitHubSignature(body, sign('{}'), SECRET)).toBe(false);
    expect(verifyGitHubSignature(body, null, SECRET)).toBe(false);
    expect(verifyGitHubSignature(body, 'sha256=deadbeef', SECRET)).toBe(false);
    expect(verifyGitHubSignature(body, sign(body.toString()), '')).toBe(false);
  });
});

describe('hasNestedQuantifiedGroup', () => {
  it.each(['(a+)+', '(a*)*', '(\\w+\\s*)+', '(a+){1,200}', '((ab)+)+'])(
    'rejects nested quantified groups: %s',
    (pattern) => {
      expect(hasNestedQuantifiedGroup(pattern)).toBe(true);
    },
  );

  it.each(['(abc)+', '(a|b)+', 'a+b+', '(\\d{4})-(\\d{2})', '[a-z]+', 'foo(bar)?'])(
    'allows safe patterns: %s',
    (pattern) => {
      expect(hasNestedQuantifiedGroup(pattern)).toBe(false);
    },
  );
});

describe('githubKind.validate', () => {
  it('requires an owner/repo repository', () => {
    expect(githubKind.validate(githubConfig({ repository: '' }), { now: '' })).toMatchObject({
      ok: false,
      errors: [{ field: 'github.repository', reason: 'repository_required', message: 'Enter a repository as owner/repo.' }],
    });
    expect(
      githubKind.validate(githubConfig({ repository: 'not-a-repo' }), { now: '' }),
    ).toMatchObject({
      ok: false,
      errors: [{ field: 'github.repository', reason: 'invalid_repository' }],
    });
    expect(githubKind.validate(githubConfig(), { now: '' }).ok).toBe(true);
  });

  it('validates regex filters and boolean filters', () => {
    expect(
      githubKind.validate(
        githubConfig({ filters: [{ field: 'title', operator: 'matches_regex', value: '(' }] }),
        { now: '' },
      ),
    ).toMatchObject({ ok: false, errors: [{ reason: 'invalid_regex' }] });
    expect(
      githubKind.validate(
        githubConfig({ filters: [{ field: 'title', operator: 'matches_regex', value: '(a+)+' }] }),
        { now: '' },
      ),
    ).toMatchObject({ ok: false, errors: [{ reason: 'unsafe_regex' }] });
    expect(
      githubKind.validate(
        githubConfig({ filters: [{ field: 'is_draft', operator: 'equals', value: 'yes' }] }),
        { now: '' },
      ),
    ).toMatchObject({ ok: false, errors: [{ reason: 'invalid_boolean_filter' }] });
    expect(
      githubKind.validate(
        githubConfig({ filters: [{ field: 'is_draft', operator: 'equals', value: 'false' }] }),
        { now: '' },
      ).ok,
    ).toBe(true);
  });
});

describe('evaluateGitHubFilters', () => {
  it('requires every filter to match (AND) and names the first failure', () => {
    const filters: GithubTriggerConfig['filters'] = [
      { field: 'base_branch', operator: 'equals', value: 'main' },
      { field: 'title', operator: 'contains', value: 'webhook' },
    ];
    expect(evaluateGitHubFilters(filters, summary())).toEqual({ matched: true });
    const failed = evaluateGitHubFilters(
      [
        { field: 'base_branch', operator: 'equals', value: 'develop' },
        { field: 'title', operator: 'contains', value: 'webhook' },
      ],
      summary(),
    );
    expect(failed).toEqual({
      matched: false,
      failed: { index: 0, field: 'base_branch', operator: 'equals' },
    });
  });

  it('matches regexes against the whole value and supports every operator', () => {
    expect(
      evaluateGitHubFilters(
        [{ field: 'title', operator: 'matches_regex', value: '.*webhook.*' }],
        summary(),
      ).matched,
    ).toBe(true);
    // Whole-value matching: a bare "webhook" does not match the longer title.
    expect(
      evaluateGitHubFilters(
        [{ field: 'title', operator: 'matches_regex', value: 'webhook' }],
        summary(),
      ).matched,
    ).toBe(false);
    expect(
      evaluateGitHubFilters([{ field: 'head_branch', operator: 'starts_with', value: 'feature/' }], summary()).matched,
    ).toBe(true);
    expect(
      evaluateGitHubFilters([{ field: 'labels', operator: 'one_of', value: 'bug, needs-review' }], summary()).matched,
    ).toBe(true);
    expect(
      evaluateGitHubFilters([{ field: 'labels', operator: 'not_one_of', value: 'bug' }], summary()).matched,
    ).toBe(true);
    expect(
      evaluateGitHubFilters([{ field: 'is_draft', operator: 'equals', value: 'false' }], summary()).matched,
    ).toBe(true);
    expect(
      evaluateGitHubFilters([{ field: 'author', operator: 'equals', value: 'someone-else' }], summary()).matched,
    ).toBe(false);
  });
});

describe('summarizeGitHubPayload', () => {
  it('keeps only the fixed, bounded fields', () => {
    const built = summarizeGitHubPayload(
      {
        action: 'opened',
        repository: { full_name: 'acme/payments' },
        sender: { login: 'octocat' },
        pull_request: {
          number: 123,
          title: 'Add refund webhook',
          body: 'x'.repeat(9000),
          html_url: 'https://github.com/acme/payments/pull/123',
          labels: [{ name: 'needs-review' }],
          draft: false,
          merged: false,
          base: { ref: 'main' },
          head: { ref: 'feature/refunds' },
          extra_secret_field: 'must not leak',
        },
      },
      'delivery-1',
      'pull_request',
    );
    expect(built).toMatchObject({
      delivery_id: 'delivery-1',
      event: 'pull_request',
      action: 'opened',
      repository: 'acme/payments',
      sender: 'octocat',
      title: 'Add refund webhook',
      labels: ['needs-review'],
      base_branch: 'main',
      head_branch: 'feature/refunds',
      is_draft: false,
      is_merged: false,
      number: 123,
    });
    expect(built.body_excerpt?.length).toBe(4096);
    expect(JSON.stringify(built)).not.toContain('must not leak');
  });
});

describe('GitHubTriggerIngress', () => {
  function ingress(overrides: Partial<ConstructorParameters<typeof GitHubTriggerIngress>[0]> = {}) {
    const attributes: Array<{ deliveryId: string; repository: string; reason: string }> = [];
    const ingested: unknown[] = [];
    const logs: Array<{ message: string; details?: Record<string, unknown> }> = [];
    const instance = new GitHubTriggerIngress({
      getSecret: async () => SECRET,
      ingest: async (input) => {
        ingested.push(input);
        return { evaluated: 1, results: [] };
      },
      attributeRejected: async (input) => {
        attributes.push(input);
      },
      log: (message, details) => logs.push({ message, ...(details ? { details } : {}) }),
      ...overrides,
    });
    return { instance, attributes, ingested, logs };
  }

  const payload = Buffer.from(
    JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/payments' },
      sender: { login: 'octocat' },
      pull_request: { number: 1, title: 'PR', body: '', base: { ref: 'main' }, head: { ref: 'f' } },
    }),
  );

  it('rejects a delivery without an id before writing anything', async () => {
    const { instance, ingested, attributes } = ingress();
    const result = await instance.handle({
      deliveryId: null,
      event: 'pull_request',
      signature: sign(payload.toString()),
      rawBody: payload,
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(result.status).toBe(400);
    expect(ingested).toHaveLength(0);
    expect(attributes).toHaveLength(0);
  });

  it('returns 401 and attributes the failure to the repository for a bad signature', async () => {
    const { instance, ingested, attributes } = ingress();
    const result = await instance.handle({
      deliveryId: 'delivery-1',
      event: 'pull_request',
      signature: 'sha256=nope',
      rawBody: payload,
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(result.status).toBe(401);
    expect(ingested).toHaveLength(0);
    expect(attributes).toEqual([
      { deliveryId: 'delivery-1', repository: 'acme/payments', reason: 'Signature verification failed.' },
    ]);
  });

  it('does not attribute a bad signature when the body cannot be parsed', async () => {
    const { instance, attributes, logs } = ingress();
    const rawBody = Buffer.from('not json');
    const result = await instance.handle({
      deliveryId: 'delivery-2',
      event: 'pull_request',
      signature: sign(rawBody.toString()),
      rawBody,
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(result.status).toBe(400);
    expect(attributes).toHaveLength(0);
    expect(logs.map((entry) => entry.message)).toContain('trigger github rejected');
  });

  it('passes a verified delivery to the evaluation pipeline', async () => {
    const { instance, ingested } = ingress();
    const result = await instance.handle({
      deliveryId: 'delivery-1',
      event: 'pull_request',
      signature: sign(payload.toString()),
      rawBody: payload,
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(result).toEqual({ status: 202, body: { accepted: true, evaluated: 1 } });
    expect(ingested).toHaveLength(1);
    expect((ingested[0] as { repository: string }).repository).toBe('acme/payments');
  });

  it('answers ignored when no trigger matched the repository', async () => {
    const { instance } = ingress({ ingest: async () => ({ evaluated: 0, results: [] }) });
    const result = await instance.handle({
      deliveryId: 'delivery-1',
      event: 'pull_request',
      signature: sign(payload.toString()),
      rawBody: payload,
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(result).toEqual({ status: 202, body: { accepted: true, ignored: true } });
  });
});
