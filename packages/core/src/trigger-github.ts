import { createHmac, timingSafeEqual } from 'node:crypto';
import type { GithubTriggerConfig } from '@brook/contracts';
import type { GithubEventSummary, TriggerRunResult } from './trigger-runner.js';
import { truncateForReason } from './trigger-kinds.js';

export interface GitHubDeliveryInput {
  /** `X-GitHub-Delivery`; a missing header is rejected before anything is written. */
  deliveryId: string | null;
  /** `X-GitHub-Event` */
  event: string | null;
  /** `X-GitHub-Signature-256` */
  signature: string | null;
  rawBody: Buffer;
  receivedAt: string;
}

export type GitHubIngressResult =
  | { status: 202; body: { accepted: true; evaluated: number } }
  | { status: 202; body: { accepted: true; ignored: true } }
  | { status: 400; body: { error: { code: 'bad_request'; message: string } } }
  | { status: 401; body: { error: { code: 'bad_request'; message: string } } };

/** HMAC-SHA256 (`sha256=` prefix) with a timing-safe comparison. Never echoes the secret. */
export function verifyGitHubSignature(
  rawBody: Buffer,
  signature: string | null,
  secret: string,
): boolean {
  if (!signature || !secret) return false;
  const provided = signature.startsWith('sha256=') ? signature.slice('sha256='.length) : signature;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const providedBuffer = Buffer.from(provided.toLowerCase(), 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (providedBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(providedBuffer, expectedBuffer);
}

const MAX_MATCH_TEXT = 4096;
const MAX_LABELS = 50;

function actualValues(summary: GithubEventSummary, field: string): string[] {
  switch (field) {
    case 'author':
      return [summary.sender ?? ''];
    case 'title':
      return [summary.title ?? ''];
    case 'body':
      return [summary.body_excerpt ?? ''];
    case 'base_branch':
      return [summary.base_branch ?? ''];
    case 'head_branch':
      return [summary.head_branch ?? ''];
    case 'labels':
      return summary.labels.slice(0, MAX_LABELS);
    case 'is_draft':
      return [summary.is_draft === null ? '' : String(summary.is_draft)];
    case 'is_merged':
      return [summary.is_merged === null ? '' : String(summary.is_merged)];
    default:
      return [''];
  }
}

function matchesOperator(
  operator: GithubTriggerConfig['filters'][number]['operator'],
  actual: string,
  value: string,
  multiValued: boolean,
): boolean {
  const text = actual.slice(0, MAX_MATCH_TEXT);
  const candidates = multiValued ? [text] : [text];
  switch (operator) {
    case 'equals':
      return candidates.some((candidate) => candidate === value);
    case 'contains':
      return candidates.some((candidate) => candidate.includes(value));
    case 'starts_with':
      return candidates.some((candidate) => candidate.startsWith(value));
    case 'one_of': {
      const list = value.split(',').map((item) => item.trim()).filter(Boolean);
      return candidates.some((candidate) => list.includes(candidate));
    }
    case 'not_one_of': {
      const list = value.split(',').map((item) => item.trim()).filter(Boolean);
      return candidates.every((candidate) => !list.includes(candidate));
    }
    case 'matches_regex': {
      let pattern: RegExp;
      try {
        pattern = new RegExp(`^(?:${value})$`);
      } catch {
        return false;
      }
      return candidates.some((candidate) => pattern.test(candidate.slice(0, MAX_MATCH_TEXT)));
    }
    default:
      return false;
  }
}

/** Every filter must match (AND). Returns the first filter that did not. */
export function evaluateGitHubFilters(
  filters: GithubTriggerConfig['filters'],
  summary: GithubEventSummary,
): { matched: boolean; failed?: { index: number; field: string; operator: string } } {
  for (let index = 0; index < filters.length; index += 1) {
    const filter = filters[index]!;
    const values = actualValues(summary, filter.field);
    const multiValued = filter.field === 'labels';
    const candidates = multiValued ? values.slice(0, MAX_LABELS) : [values[0] ?? ''];
    const matched = multiValued
      ? evaluateMulti(candidates, filter.operator, filter.value)
      : matchesOperator(filter.operator, candidates[0] ?? '', filter.value, false);
    if (!matched) {
      return { matched: false, failed: { index, field: filter.field, operator: filter.operator } };
    }
  }
  return { matched: true };
}

function evaluateMulti(
  candidates: string[],
  operator: GithubTriggerConfig['filters'][number]['operator'],
  value: string,
): boolean {
  if (operator === 'not_one_of') {
    const list = value.split(',').map((item) => item.trim()).filter(Boolean);
    if (candidates.length === 0) return true;
    return candidates.every((candidate) => !list.includes(candidate.slice(0, MAX_MATCH_TEXT)));
  }
  if (candidates.length === 0) return false;
  return candidates.some((candidate) =>
    matchesOperator(operator, candidate, value, true),
  );
}

const FILTER_FIELD_LABELS: Record<string, string> = {
  author: 'Author',
  title: 'Title',
  body: 'Body',
  base_branch: 'Base branch',
  head_branch: 'Head branch',
  labels: 'Labels',
  is_draft: 'Is draft',
  is_merged: 'Is merged',
};

const FILTER_OPERATOR_LABELS: Record<string, string> = {
  equals: 'equals',
  contains: 'contains',
  starts_with: 'starts with',
  one_of: 'is one of',
  not_one_of: 'is not one of',
  matches_regex: 'matches regex',
};

export function describeFilter(
  filter: GithubTriggerConfig['filters'][number],
): string {
  const field = FILTER_FIELD_LABELS[filter.field] ?? filter.field;
  const operator = FILTER_OPERATOR_LABELS[filter.operator] ?? filter.operator;
  return `${field} ${operator} ${filter.value}`;
}

const EVENT_LABELS: Record<string, string> = {
  pull_request: 'Pull request',
  issues: 'Issue',
  release: 'Release',
};

export function githubEventLabel(event: string): string {
  return EVENT_LABELS[event] ?? event;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Distill a webhook payload into the fixed, bounded summary that is recorded
 * and written into the project. The raw payload is never stored.
 */
export function summarizeGitHubPayload(
  payload: Record<string, unknown>,
  deliveryId: string,
  event: string,
): GithubEventSummary {
  const repository = readRecord(payload.repository);
  const repositoryName = readString(repository?.full_name) ?? '';
  const sender = readRecord(payload.sender);
  const pullRequest = readRecord(payload.pull_request);
  const issue = readRecord(payload.issue);
  const release = readRecord(payload.release);
  const subject = pullRequest ?? issue ?? release;
  const base = readRecord(pullRequest?.base);
  const head = readRecord(pullRequest?.head);
  const rawLabels = Array.isArray(subject?.labels) ? (subject?.labels as unknown[]) : [];
  const labels = rawLabels
    .map((label) => {
      if (typeof label === 'string') return label;
      const record = readRecord(label);
      return readString(record?.name) ?? '';
    })
    .filter(Boolean)
    .slice(0, MAX_LABELS);
  const body = readString(subject?.body);
  const numberValue = subject?.number;
  return {
    delivery_id: deliveryId,
    event,
    action: readString(payload.action),
    repository: repositoryName,
    sender: readString(sender?.login),
    title: subject ? truncateForReason(readString(subject.title) ?? readString(subject.name) ?? '', 200) || null : null,
    body_excerpt: body ? body.slice(0, 4096) : null,
    url: subject ? readString(subject.html_url) : null,
    number: typeof numberValue === 'number' ? numberValue : null,
    labels,
    base_branch: readString(base?.ref),
    head_branch: readString(head?.ref),
    is_draft: typeof pullRequest?.draft === 'boolean' ? (pullRequest.draft as boolean) : null,
    is_merged: typeof pullRequest?.merged === 'boolean' ? (pullRequest.merged as boolean) : null,
  };
}

export interface GitHubIngressDeps {
  getSecret: () => Promise<string | null>;
  ingest: (input: {
    deliveryId: string;
    event: string;
    action: string | null;
    repository: string;
    summary: GithubEventSummary;
    receivedAt: string;
  }) => Promise<{ evaluated: number; results: TriggerRunResult[] }>;
  /** Best-effort attribution for an unverified delivery (repository name only). */
  attributeRejected?: (input: {
    deliveryId: string;
    repository: string;
    reason: string;
  }) => Promise<void>;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

/**
 * The single GitHub ingress entry point. The HTTP binding is deliberately not
 * registered yet (the inbound transport is undecided); everything below the
 * transport lives here and in the deterministic evaluation pipeline.
 */
export class GitHubTriggerIngress {
  constructor(private readonly deps: GitHubIngressDeps) {}

  async handle(delivery: GitHubDeliveryInput): Promise<GitHubIngressResult> {
    const deliveryId = (delivery.deliveryId ?? '').trim();
    if (!deliveryId) {
      return {
        status: 400,
        body: { error: { code: 'bad_request', message: 'missing X-GitHub-Delivery header' } },
      };
    }
    const secret = await this.deps.getSecret();
    const event = (delivery.event ?? '').trim() || 'unknown';
    if (!secret || !verifyGitHubSignature(delivery.rawBody, delivery.signature, secret)) {
      await this.attributeRejected(delivery, deliveryId);
      this.deps.log?.('trigger github rejected', { delivery_id: deliveryId, reason: 'signature' });
      return { status: 401, body: { error: { code: 'bad_request', message: 'invalid signature' } } };
    }
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(delivery.rawBody.toString('utf8'));
      const record = readRecord(parsed);
      if (!record) throw new Error('payload must be an object');
      payload = record;
    } catch {
      this.deps.log?.('trigger github rejected', {
        delivery_id: deliveryId,
        reason: 'invalid_payload',
      });
      return {
        status: 400,
        body: { error: { code: 'bad_request', message: 'Could not parse the GitHub payload.' } },
      };
    }
    const summary = summarizeGitHubPayload(payload, deliveryId, event);
    if (!summary.repository) {
      return { status: 202, body: { accepted: true, ignored: true } };
    }
    const result = await this.deps.ingest({
      deliveryId,
      event,
      action: summary.action,
      repository: summary.repository,
      summary,
      receivedAt: delivery.receivedAt,
    });
    if (result.evaluated === 0) {
      return { status: 202, body: { accepted: true, ignored: true } };
    }
    return { status: 202, body: { accepted: true, evaluated: result.evaluated } };
  }

  /**
   * An unverified payload is parsed once, only to find which triggers to
   * attribute the failure to. Nothing from it is stored, logged or echoed
   * beyond the repository name used for matching.
   */
  private async attributeRejected(delivery: GitHubDeliveryInput, deliveryId: string): Promise<void> {
    if (!this.deps.attributeRejected) return;
    let repository = '';
    try {
      const parsed: unknown = JSON.parse(delivery.rawBody.toString('utf8'));
      const record = readRecord(parsed);
      const repo = readRecord(record?.repository);
      repository = readString(repo?.full_name) ?? '';
    } catch {
      repository = '';
    }
    if (!repository) return;
    await this.deps
      .attributeRejected({ deliveryId, repository, reason: 'Signature verification failed.' })
      .catch(() => undefined);
  }
}
