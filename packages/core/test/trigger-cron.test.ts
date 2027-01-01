import { describe, expect, it } from 'vitest';
import {
  compileSchedule,
  describeSchedule,
  isValidTimeZone,
  nextFireAt,
  parseCron,
} from '../src/trigger-cron.js';
import type { ScheduleTriggerConfig } from '@brook/contracts';

function schedule(overrides: Partial<ScheduleTriggerConfig>): ScheduleTriggerConfig {
  return {
    preset: 'daily',
    time: '09:00',
    timezone: 'Asia/Shanghai',
    overlap: 'skip',
    max_runs_per_hour: null,
    ...overrides,
  };
}

describe('parseCron', () => {
  it('accepts lists, ranges, steps and wildcards', () => {
    const parsed = parseCron('0 9 * * 1-5');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.fields.minute).toEqual([0]);
    expect(parsed.fields.hour).toEqual([9]);
    expect(parsed.fields.dayOfWeek).toEqual([1, 2, 3, 4, 5]);
    const stepped = parseCron('*/15 * * * *');
    expect(stepped.ok && stepped.fields.minute).toEqual([0, 15, 30, 45]);
    const listed = parseCron('0,30 8,20 * * *');
    expect(listed.ok && listed.fields.minute).toEqual([0, 30]);
  });

  it('rejects expressions that are not five in-range fields', () => {
    expect(parseCron('61 * * * *').ok).toBe(false);
    expect(parseCron('* * * *').ok).toBe(false);
    expect(parseCron('* * * * * *').ok).toBe(false);
    expect(parseCron('0 9 * * MON').ok).toBe(false);
    expect(parseCron('0 0 32 * *').ok).toBe(false);
    expect(parseCron('0 9 * * 8').ok).toBe(false);
  });

  it('accepts 7 as Sunday and folds it into 0', () => {
    const sunday = parseCron('0 9 * * 7');
    expect(sunday.ok).toBe(true);
    if (!sunday.ok) return;
    expect(sunday.fields.dayOfWeek).toEqual([0]);
    const listed = parseCron('0 9 * * 7,1');
    expect(listed.ok && listed.fields.dayOfWeek).toEqual([0, 1]);
    expect(parseCron('0 9 * * *').ok).toBe(true);
  });
});

describe('compileSchedule', () => {
  it('compiles every preset into a five-field expression', () => {
    expect(compileSchedule(schedule({ preset: 'hourly', minute: 30 }))).toEqual({
      ok: true,
      cron: '30 * * * *',
    });
    expect(compileSchedule(schedule({ preset: 'daily', time: '09:00' }))).toEqual({
      ok: true,
      cron: '0 9 * * *',
    });
    expect(compileSchedule(schedule({ preset: 'weekly', time: '08:30', weekday: 1 }))).toEqual({
      ok: true,
      cron: '30 8 * * 1',
    });
    expect(compileSchedule(schedule({ preset: 'custom', cron: '0 9 * * 1-5' }))).toEqual({
      ok: true,
      cron: '0 9 * * 1-5',
    });
    // An hourly preset without a minute defaults to minute 0.
    expect(compileSchedule(schedule({ preset: 'hourly' }))).toEqual({ ok: true, cron: '0 * * * *' });
  });

  it('returns reasoned failures instead of throwing', () => {
    expect(compileSchedule(schedule({ preset: 'daily', time: '' }))).toMatchObject({
      ok: false,
      field: 'schedule.time',
      reason: 'time_required',
      message: 'Enter a time.',
    });
    expect(compileSchedule(schedule({ preset: 'daily', time: '9:00' }))).toMatchObject({
      ok: false,
      field: 'schedule.time',
      reason: 'time_invalid',
    });
    expect(compileSchedule(schedule({ preset: 'daily', time: '25:00' }))).toMatchObject({
      ok: false,
      reason: 'time_invalid',
    });
    expect(compileSchedule(schedule({ preset: 'custom', cron: '' }))).toMatchObject({
      ok: false,
      field: 'schedule.cron',
      reason: 'cron_required',
      message: 'Enter a cron expression.',
    });
    expect(compileSchedule(schedule({ preset: 'custom', cron: '61 * * * *' }))).toMatchObject({
      ok: false,
      field: 'schedule.cron',
      reason: 'invalid_cron',
      message: 'Enter a valid 5-field cron expression.',
    });
    expect(compileSchedule(schedule({ preset: 'hourly', minute: 61 }))).toMatchObject({
      ok: false,
      field: 'schedule.minute',
      reason: 'minute_invalid',
    });
    expect(compileSchedule(schedule({ preset: 'weekly', weekday: 9 }))).toMatchObject({
      ok: false,
      field: 'schedule.weekday',
      reason: 'weekday_invalid',
    });
    expect(compileSchedule(schedule({ timezone: 'Mars/Phobos' }))).toMatchObject({
      ok: false,
      field: 'schedule.timezone',
      reason: 'invalid_timezone',
    });
  });

  it('describes schedules with the time zone visible', () => {
    expect(describeSchedule(schedule({}), '0 9 * * *')).toBe(
      'Every day at 09:00 (Asia/Shanghai)',
    );
    expect(describeSchedule(schedule({ preset: 'hourly', minute: 30 }), '30 * * * *')).toBe(
      'Every hour at minute 30 (Asia/Shanghai)',
    );
    expect(
      describeSchedule(schedule({ preset: 'weekly', time: '08:30', weekday: 1 }), '30 8 * * 1'),
    ).toBe('Every week on Monday at 08:30 (Asia/Shanghai)');
    expect(
      describeSchedule(schedule({ preset: 'custom', cron: '0 9 * * 1-5' }), '0 9 * * 1-5'),
    ).toBe('0 9 * * 1-5 · Asia/Shanghai');
  });
});

describe('nextFireAt', () => {
  it('returns the UTC instant of the local wall time', () => {
    expect(nextFireAt('0 9 * * *', 'Asia/Shanghai', '2026-01-02T12:00:00.000Z')).toBe(
      '2026-01-03T01:00:00.000Z',
    );
  });

  it('skips a DST gap and fires once inside a repeated hour', () => {
    // 02:30 does not exist in America/New_York on 2026-03-08, so the gap day
    // is skipped entirely: the next fire is 02:30 EDT on 2026-03-09 (06:30Z).
    expect(nextFireAt('30 2 * * *', 'America/New_York', '2026-03-07T12:00:00.000Z')).toBe(
      '2026-03-09T06:30:00.000Z',
    );
    // 01:30 happens twice on 2026-11-01; only the earlier instant fires.
    expect(nextFireAt('30 1 * * *', 'America/New_York', '2026-10-31T12:00:00.000Z')).toBe(
      '2026-11-01T05:30:00.000Z',
    );
  });

  it('always lands on a zero second boundary and supports every-minute', () => {
    const next = nextFireAt('* * * * *', 'UTC', '2026-01-01T00:00:30.000Z');
    expect(next).toBe('2026-01-01T00:01:00.000Z');
    expect(next?.endsWith(':00.000Z')).toBe(true);
  });

  it('returns null for expressions that never run', () => {
    expect(nextFireAt('0 0 30 2 *', 'Asia/Shanghai', '2026-01-01T00:00:00.000Z')).toBeNull();
  });

  it('scans eight years so Feb 29 across a non-leap century year is found', () => {
    expect(nextFireAt('0 0 29 2 *', 'UTC', '2097-01-01T00:00:00.000Z')).toBe(
      '2104-02-29T00:00:00.000Z',
    );
  });

  it('keeps the day-of-month / day-of-week OR rule from Vixie cron', () => {
    // 15th OR Monday: the first Monday after 2026-01-01 is Jan 5.
    expect(nextFireAt('0 0 15 * 1', 'UTC', '2026-01-01T00:00:00.000Z')).toBe(
      '2026-01-05T00:00:00.000Z',
    );
  });

  it('fires on Sunday for a 7 day-of-week field', () => {
    // 2026-01-01 is a Thursday, so the next Sunday is 2026-01-04.
    expect(nextFireAt('0 9 * * 7', 'Asia/Shanghai', '2026-01-01T00:00:00.000Z')).toBe(
      '2026-01-04T01:00:00.000Z',
    );
    expect(nextFireAt('0 9 * * 7', 'Asia/Shanghai', '2026-01-01T00:00:00.000Z')).toBe(
      nextFireAt('0 9 * * 0', 'Asia/Shanghai', '2026-01-01T00:00:00.000Z'),
    );
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects unknown or empty ones', () => {
    expect(isValidTimeZone('Asia/Shanghai')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Phobos')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });
});
