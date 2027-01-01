import { afterEach, describe, expect, it } from 'vitest';
import type { TriggerActivityOutcome } from '@brook/contracts';
import { createTriggerHarness, dailyScheduleInput, type TriggerHarness } from './trigger-harness.js';

const harnesses: TriggerHarness[] = [];

async function setup(): Promise<TriggerHarness> {
  const harness = await createTriggerHarness();
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

function githubSummary(overrides: Record<string, unknown> = {}) {
  return {
    delivery_id: 'delivery-1',
    event: 'pull_request',
    action: 'opened',
    repository: 'acme/payments',
    sender: 'octocat',
    title: 'Add refund webhook',
    body_excerpt: 'body',
    url: 'https://github.com/acme/payments/pull/123',
    number: 123,
    labels: [],
    base_branch: 'main',
    head_branch: 'feature/refunds',
    is_draft: false,
    is_merged: false,
    ...overrides,
  };
}

describe('TriggerRunner', () => {
  it('creates and starts a project for a due schedule point', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    const result = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: '2026-01-03T01:00:00.000Z',
      at: harness.clock.now,
      scheduledAt: '2026-01-03T01:00:00.000Z',
      reasonPrefix: 'Scheduled run · ',
    });
    expect(result.outcome).toBe('created');
    expect(result.projectId).toBe('prj_1');
    expect(harness.projects.get('prj_1')?.status).toBe('running');
    expect(harness.projects.get('prj_1')?.name).toBe('Daily review · 2026-01-03 09:00');
    expect(result.reason).toBe('Scheduled run · 2026-01-03 09:00 (Asia/Shanghai)');
    const rows = await harness.activity.list(trigger.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('created');
    expect(rows[0]?.dedupe_key).toBe('2026-01-03T01:00:00.000Z');
  });

  it('fails without a project when the target no longer exists', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    harness.targetNames.clear();
    const result = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: 'k',
      at: harness.clock.now,
    });
    expect(result.outcome).toBe('failed');
    expect(result.projectId).toBeNull();
    expect(result.reason).toBe('The target workflow no longer exists.');
    expect(harness.projects.size).toBe(0);
  });

  it('records a failed row with the project id when the project cannot start', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    harness.startShouldFail.value = 'preflight failed';
    const result = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: 'k',
      at: harness.clock.now,
    });
    expect(result.outcome).toBe('failed');
    expect(result.projectId).toBe('prj_1');
    expect(result.reason).toContain('Project created but could not start: preflight failed');
    expect(harness.projects.size).toBe(1);
  });

  it('records a failed row without a project when project creation throws', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    harness.createShouldFail.value = 'workflow is invalid';
    const result = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: 'k',
      at: harness.clock.now,
    });
    expect(result).toMatchObject({ outcome: 'failed', projectId: null, reason: 'workflow is invalid' });
  });

  it('skips while the previous project is still active and re-runs once it is terminal', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    const first = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: '1',
      at: harness.clock.now,
    });
    expect(first.outcome).toBe('created');

    const second = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: '2',
      at: harness.clock.now,
    });
    expect(second.outcome).toBe('skipped');
    expect(second.reason).toBe('Previous run is still active: prj_1 is running.');
    expect(harness.projects.size).toBe(1);

    // A skipped row does not hide the active project: the next run still skips.
    harness.projects.get('prj_1')!.status = 'passed';
    const third = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: '3',
      at: harness.clock.now,
    });
    expect(third.outcome).toBe('created');
    expect(harness.projects.size).toBe(2);
  });

  it('keeps skipping when a skipped / rate limited row arrives between created rows', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    await harness.runner.run({ trigger, source: 'schedule', dedupeKey: '1', at: harness.clock.now });
    await harness.activity.append({
      trigger_id: trigger.id,
      outcome: 'rate_limited',
      source: 'schedule',
      at: harness.clock.now,
    });
    const result = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: '2',
      at: harness.clock.now,
    });
    expect(result.outcome).toBe('skipped');
    expect(harness.projects.size).toBe(1);
  });

  it('runs in parallel when overlap is parallel', async () => {
    const harness = await setup();
    const trigger = await harness.seed({
      ...dailyScheduleInput,
      kind_config: {
        schedule: {
          preset: 'daily',
          time: '09:00',
          timezone: 'Asia/Shanghai',
          overlap: 'parallel',
          max_runs_per_hour: null,
        },
      },
    });
    await harness.runner.run({ trigger, source: 'schedule', dedupeKey: '1', at: harness.clock.now });
    const second = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: '2',
      at: harness.clock.now,
    });
    expect(second.outcome).toBe('created');
    expect(harness.projects.size).toBe(2);
  });

  it('enqueues (no claim, no activity row) for buffer_one when the previous run is active', async () => {
    const harness = await setup();
    const trigger = await harness.seed({
      ...dailyScheduleInput,
      kind_config: {
        schedule: {
          preset: 'daily',
          time: '09:00',
          timezone: 'Asia/Shanghai',
          overlap: 'buffer_one',
          max_runs_per_hour: null,
        },
      },
    });
    await harness.runner.run({ trigger, source: 'schedule', dedupeKey: '1', at: harness.clock.now });
    const queued = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: '2',
      at: harness.clock.now,
    });
    expect(queued.queued).toBe(true);
    expect(queued.activity).toBeNull();
    expect(await harness.activity.hasClaim(trigger.id, '2')).toBe(false);
    expect(await harness.activity.list(trigger.id)).toHaveLength(1);

    // With the slot taken, the next point records a skipped row naming the queue.
    const slotTaken = await harness.runner.run({
      trigger: { ...trigger, pending_scheduled_at: '2' },
      source: 'schedule',
      dedupeKey: '3',
      at: harness.clock.now,
    });
    expect(slotTaken.outcome).toBe('skipped');
    expect(slotTaken.reason).toBe('Previous run is still active and one run is already queued.');
  });

  it('degrades buffer_one to skip for GitHub deliveries (no queue slot exists)', async () => {
    const harness = await setup();
    const trigger = await harness.seed({
      ...dailyScheduleInput,
      kind: 'github',
      kind_config: {
        github: {
          repository: 'acme/payments',
          event: 'pull_request',
          action: null,
          filters: [],
          overlap: 'buffer_one',
          max_runs_per_hour: null,
        },
      },
    });
    await harness.runner.run({
      trigger,
      source: 'github',
      dedupeKey: 'd1',
      at: harness.clock.now,
      github: githubSummary(),
    });
    const second = await harness.runner.run({
      trigger,
      source: 'github',
      dedupeKey: 'd2',
      at: harness.clock.now,
      github: githubSummary({ delivery_id: 'd2' }),
    });
    expect(second.outcome).toBe('skipped');
    expect(second.reason).toBe('Previous run is still active: prj_1 is running.');
    expect(second.reason).not.toContain('already queued');
  });

  it('writes the untrusted event file for GitHub runs and prefixes the reason', async () => {
    const harness = await setup();
    const trigger = await harness.seed({
      ...githubInputLike(),
    });
    const result = await harness.runner.run({
      trigger,
      source: 'github',
      dedupeKey: 'delivery-1',
      at: harness.clock.now,
      github: githubSummary(),
    });
    expect(result.outcome).toBe('created');
    expect(result.reason).toBe('GitHub event · pull_request.opened from acme/payments');
    const file = harness.files.get('prj_1/inputs/trigger-event.json');
    expect(file).toBeTruthy();
    const parsed = JSON.parse(file!);
    expect(parsed).toMatchObject({
      schema: 'trigger-event/v1',
      untrusted: true,
      delivery_id: 'delivery-1',
      repository: 'acme/payments',
      title: 'Add refund webhook',
    });
    expect(harness.projects.get('prj_1')?.name).toBe('PR review · 2026-01-01 00:00 UTC');
  });

  it('enforces max_runs_per_hour and records rate_limited', async () => {
    const harness = await setup();
    const trigger = await harness.seed({
      ...githubInputLike(),
      kind_config: {
        github: {
          repository: 'acme/payments',
          event: 'pull_request',
          action: null,
          filters: [],
          overlap: 'parallel',
          max_runs_per_hour: 1,
        },
      },
    });
    const first = await harness.runner.run({
      trigger,
      source: 'github',
      dedupeKey: 'd1',
      at: harness.clock.now,
      github: githubSummary(),
    });
    expect(first.outcome).toBe('created');
    const second = await harness.runner.run({
      trigger,
      source: 'github',
      dedupeKey: 'd2',
      at: harness.clock.now,
      github: githubSummary({ delivery_id: 'd2' }),
    });
    expect(second.outcome).toBe('rate_limited');
    expect(second.reason).toBe('Hourly limit of 1 runs reached.');
  });

  it('claims exactly once and does not repeat a run for the same dedupe key', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    const first = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: 'same',
      at: harness.clock.now,
    });
    expect(first.outcome).toBe('created');
    harness.projects.get('prj_1')!.status = 'passed';
    const second = await harness.runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: 'same',
      at: harness.clock.now,
    });
    expect(second.outcome).toBe('duplicate');
    expect(second.activity).toBeNull();
    expect(harness.projects.size).toBe(1);
  });

  it('does not claim again when the caller already claimed (skipClaim)', async () => {
    const harness = await setup();
    const trigger = await harness.seed(githubInputLike());
    expect(await harness.activity.claim(trigger.id, 'd1')).toBe(true);
    const result = await harness.runner.run({
      trigger,
      source: 'github',
      dedupeKey: 'd1',
      at: harness.clock.now,
      github: githubSummary(),
      skipClaim: true,
    });
    expect(result.outcome).toBe('created');
  });

  it('never claims manual runs, so two Run now clicks both create a project', async () => {
    const harness = await setup();
    const trigger = await harness.seed(dailyScheduleInput);
    const first = await harness.runner.run({
      trigger,
      source: 'manual',
      dedupeKey: 'manual:1',
      at: harness.clock.now,
      reasonPrefix: 'Manual run · ',
      skipOverlap: true,
      skipRateLimit: true,
    });
    const second = await harness.runner.run({
      trigger,
      source: 'manual',
      dedupeKey: 'manual:2',
      at: harness.clock.now,
      reasonPrefix: 'Manual run · ',
      skipOverlap: true,
      skipRateLimit: true,
    });
    expect([first.outcome, second.outcome]).toEqual<TriggerActivityOutcome[]>(['created', 'created']);
    expect(first.reason).toBe('Manual run · Daily review');
    expect(harness.projects.size).toBe(2);
  });

  it('truncates payload-derived reason fragments to 200 characters', async () => {
    const harness = await setup();
    const trigger = await harness.seed(githubInputLike());
    const result = await harness.runner.run({
      trigger,
      source: 'github',
      dedupeKey: 'd1',
      at: harness.clock.now,
      github: githubSummary({ title: 'x'.repeat(500), repository: 'acme/payments' }),
    });
    expect(result.outcome).toBe('created');
    expect((result.reason ?? '').length).toBeLessThanOrEqual(200);
  });
});

function githubInputLike() {
  return {
    ...dailyScheduleInput,
    name: 'PR review',
    kind: 'github' as const,
    kind_config: {
      github: {
        repository: 'acme/payments',
        event: 'pull_request' as const,
        action: null,
        filters: [],
        overlap: 'skip' as const,
        max_runs_per_hour: null,
      },
    },
  };
}
