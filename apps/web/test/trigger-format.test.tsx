import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  describeOutcome,
  formatNextRun,
  formatRelativeSigned,
} from '../src/trigger-format';

describe('describeOutcome', () => {
  it('maps every outcome to its label, icon and tone', () => {
    const expected: Array<[string, string, string]> = [
      ['created', 'Created project', 'green'],
      ['failed', 'Failed: boom', 'red'],
      ['filtered', 'Filtered out', 'muted'],
      ['duplicate', 'Duplicate delivery', 'muted'],
      ['rate_limited', 'Rate limited', 'amber'],
      ['skipped', 'Skipped — previous run still active', 'muted'],
      ['paused', 'Ignored — trigger is paused', 'muted'],
    ];
    for (const [outcome, label, tone] of expected) {
      const display = describeOutcome(outcome, outcome === 'failed' ? 'boom' : null);
      expect(display.label).toBe(label);
      expect(display.tone).toBe(tone);
      expect(renderToStaticMarkup(<>{display.icon}</>)).toContain('<svg');
    }
  });

  it('shows unknown outcomes verbatim and uses the fallback failed reason', () => {
    expect(describeOutcome('something_new', null).label).toBe('something_new');
    expect(describeOutcome('failed', null).label).toBe('Failed: Unknown error');
  });
});

describe('formatNextRun', () => {
  it('always includes absolute time, relative time and the IANA zone', () => {
    const text = formatNextRun({
      kind: 'schedule',
      enabled: true,
      nextFireAt: '2026-01-03T01:00:00.000Z',
      timezone: 'Asia/Shanghai',
    });
    expect(text).toContain('Jan 3, 2026, 09:00');
    expect(text).toContain('(');
    expect(text).toMatch(/(in \d+[smhd]|\d+[smhd] ago)/);
    expect(text).toContain('· Asia/Shanghai');
  });

  it('shows a dash when paused, no upcoming run when empty, and event states for github', () => {
    expect(
      formatNextRun({
        kind: 'schedule',
        enabled: false,
        nextFireAt: null,
        timezone: 'Asia/Shanghai',
      }),
    ).toBe('—');
    expect(
      formatNextRun({
        kind: 'schedule',
        enabled: true,
        nextFireAt: null,
        timezone: 'Asia/Shanghai',
      }),
    ).toBe('No upcoming run');
    expect(
      formatNextRun({
        kind: 'github',
        enabled: true,
        nextFireAt: null,
        timezone: null,
        receivesEvents: true,
      }),
    ).toBe('Waiting for events');
    expect(
      formatNextRun({
        kind: 'github',
        enabled: true,
        nextFireAt: null,
        timezone: null,
        receivesEvents: false,
      }),
    ).toBe('Not receiving events');
  });
});

describe('formatRelativeSigned', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  it('keeps the direction of the distance', () => {
    expect(formatRelativeSigned('2026-01-01T03:00:00.000Z', now)).toBe('in 3h');
    expect(formatRelativeSigned('2025-12-31T21:00:00.000Z', now)).toBe('3h ago');
    expect(formatRelativeSigned('2026-01-01T00:30:00.000Z', now)).toBe('in 30m');
    expect(formatRelativeSigned(null, now)).toBe('—');
  });
});
