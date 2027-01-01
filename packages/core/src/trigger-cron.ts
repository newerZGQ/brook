import type { ScheduleTriggerConfig } from '@brook/contracts';

/**
 * Five-field cron + IANA time zone engine.
 *
 * Zero dependencies on purpose: Node's ICU data (`Intl.DateTimeFormat`) is
 * enough for IANA conversions, and the DST policy required by the PRD (gaps
 * are skipped, repeated local times fire once at the earlier instant) needs
 * exact control that most cron libraries do not expose.
 */

export interface CronFields {
  minute: number[];
  hour: number[];
  dayOfMonth: number[];
  month: number[];
  dayOfWeek: number[];
}

export type CronParseResult = { ok: true; fields: CronFields } | { ok: false; message: string };

/** 8 years covers the largest gap between two Feb 29s (across a non-leap century year). */
const MAX_SCAN_DAYS = 2928;

const FIELD_BOUNDS: Array<{ min: number; max: number; label: string }> = [
  { min: 0, max: 59, label: 'minute' },
  { min: 0, max: 23, label: 'hour' },
  { min: 1, max: 31, label: 'day-of-month' },
  { min: 1, max: 12, label: 'month' },
  // 7 is accepted as Sunday and normalised to 0 once the field is parsed.
  { min: 0, max: 7, label: 'day-of-week' },
];

function parseFieldValue(raw: string, bound: { min: number; max: number; label: string }): number[] {
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    if (part === '') throw new Error(`empty ${bound.label} field entry`);
    const [rangePart, stepPart] = part.split('/');
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) throw new Error(`invalid ${bound.label} step: ${stepPart}`);
      step = Number(stepPart);
      if (step <= 0) throw new Error(`invalid ${bound.label} step: ${stepPart}`);
    }
    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = bound.min;
      end = bound.max;
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-');
      if (!/^\d+$/.test(a ?? '') || !/^\d+$/.test(b ?? '')) {
        throw new Error(`invalid ${bound.label} range: ${rangePart}`);
      }
      start = Number(a);
      end = Number(b);
      if (start > end) throw new Error(`invalid ${bound.label} range: ${rangePart}`);
    } else {
      if (!/^\d+$/.test(rangePart)) throw new Error(`invalid ${bound.label} value: ${rangePart}`);
      start = Number(rangePart);
      end = stepPart === undefined ? start : bound.max;
    }
    if (start < bound.min || end > bound.max) {
      throw new Error(`${bound.label} out of range: ${part}`);
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

/** Parse a standard 5-field cron expression (`*`, numbers, ranges, lists, `/step`). */
export function parseCron(expression: string): CronParseResult {
  if (typeof expression !== 'string') {
    return { ok: false, message: 'Enter a valid 5-field cron expression.' };
  }
  const parts = expression.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) {
    return { ok: false, message: 'Enter a valid 5-field cron expression.' };
  }
  const fields: number[][] = [];
  try {
    for (let index = 0; index < 5; index += 1) {
      fields.push(parseFieldValue(parts[index]!, FIELD_BOUNDS[index]!));
    }
  } catch {
    return { ok: false, message: 'Enter a valid 5-field cron expression.' };
  }
  // Day-of-week 7 is a common alias for Sunday in cron implementations; the
  // field bound accepts 0..7 (see FIELD_BOUNDS) and 7 folds into 0 here.
  const dow = fields[4]!;
  if (dow.includes(7)) {
    const normalized = new Set(dow.filter((value) => value !== 7));
    normalized.add(0);
    fields[4] = [...normalized].sort((a, b) => a - b);
  }
  return {
    ok: true,
    fields: {
      minute: fields[0]!,
      hour: fields[1]!,
      dayOfMonth: fields[2]!,
      month: fields[3]!,
      dayOfWeek: fields[4]!,
    },
  };
}

export type CompileScheduleReason =
  | 'time_required'
  | 'time_invalid'
  | 'minute_invalid'
  | 'weekday_invalid'
  | 'cron_required'
  | 'invalid_cron'
  | 'invalid_timezone';

export type CompileScheduleResult =
  | { ok: true; cron: string }
  | {
      ok: false;
      field:
        | 'schedule.cron'
        | 'schedule.time'
        | 'schedule.minute'
        | 'schedule.weekday'
        | 'schedule.timezone';
      reason: CompileScheduleReason;
      message: string;
    };

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Compile a schedule preset into a 5-field cron expression, validating its fields. */
export function compileSchedule(config: ScheduleTriggerConfig): CompileScheduleResult {
  if (!isValidTimeZone(config.timezone)) {
    return {
      ok: false,
      field: 'schedule.timezone',
      reason: 'invalid_timezone',
      message: 'Enter a valid IANA time zone.',
    };
  }
  switch (config.preset) {
    case 'hourly': {
      const minute = config.minute ?? 0;
      if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
        return {
          ok: false,
          field: 'schedule.minute',
          reason: 'minute_invalid',
          message: 'Enter a minute between 0 and 59.',
        };
      }
      return { ok: true, cron: `${minute} * * * *` };
    }
    case 'daily':
    case 'weekly': {
      const time = (config.time ?? '').trim();
      if (!time) {
        return {
          ok: false,
          field: 'schedule.time',
          reason: 'time_required',
          message: 'Enter a time.',
        };
      }
      const match = TIME_PATTERN.exec(time);
      if (!match) {
        return {
          ok: false,
          field: 'schedule.time',
          reason: 'time_invalid',
          message: 'Enter a time as HH:MM.',
        };
      }
      const hour = Number(match[1]);
      const minute = Number(match[2]);
      if (config.preset === 'daily') return { ok: true, cron: `${minute} ${hour} * * *` };
      const weekday = config.weekday ?? 1;
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
        return {
          ok: false,
          field: 'schedule.weekday',
          reason: 'weekday_invalid',
          message: 'Enter a day of week between 0 and 6.',
        };
      }
      return { ok: true, cron: `${minute} ${hour} * * ${weekday}` };
    }
    case 'custom': {
      const cron = (config.cron ?? '').trim().replace(/\s+/g, ' ');
      if (!cron) {
        return {
          ok: false,
          field: 'schedule.cron',
          reason: 'cron_required',
          message: 'Enter a cron expression.',
        };
      }
      const parsed = parseCron(cron);
      if (!parsed.ok) {
        return {
          ok: false,
          field: 'schedule.cron',
          reason: 'invalid_cron',
          message: 'Enter a valid 5-field cron expression.',
        };
      }
      return { ok: true, cron };
    }
    default:
      return {
        ok: false,
        field: 'schedule.cron',
        reason: 'invalid_cron',
        message: 'Enter a valid 5-field cron expression.',
      };
  }
}

export function isValidTimeZone(timezone: string): boolean {
  if (typeof timezone !== 'string' || !timezone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function localParts(timeZone: string, utcMs: number): LocalParts {
  const parts = formatterFor(timeZone).formatToParts(new Date(utcMs));
  const read = (type: string): number => {
    const part = parts.find((entry) => entry.type === type)?.value;
    return part === undefined ? 0 : Number(part);
  };
  const hour = read('hour');
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: hour === 24 ? 0 : hour,
    minute: read('minute'),
    second: read('second'),
  };
}

/** Offset of `timeZone` at the given UTC instant, in milliseconds. */
function offsetMsAt(timeZone: string, utcMs: number): number {
  const truncated = Math.floor(utcMs / 1000) * 1000;
  const parts = localParts(timeZone, truncated);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - truncated;
}

/**
 * Every UTC instant whose local wall time in `timeZone` is exactly the given
 * local time. Zero results means the local time sits in a DST gap; two results
 * mean the local time happens twice.
 */
export function zonedTimeToUtc(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number[] {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const offsets = new Set<number>([
    offsetMsAt(timeZone, guess - 14 * 3600_000),
    offsetMsAt(timeZone, guess),
    offsetMsAt(timeZone, guess + 14 * 3600_000),
  ]);
  const results = new Set<number>();
  for (const offset of offsets) {
    const candidate = guess - offset;
    const parts = localParts(timeZone, candidate);
    if (
      parts.year === year &&
      parts.month === month &&
      parts.day === day &&
      parts.hour === hour &&
      parts.minute === minute
    ) {
      results.add(candidate);
    }
  }
  return [...results].sort((a, b) => a - b);
}

function dayMatches(fields: CronFields, year: number, month: number, day: number): boolean {
  if (!fields.month.includes(month)) return false;
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const domAll = fields.dayOfMonth.length === 31;
  const dowAll = fields.dayOfWeek.length === 7;
  const domMatch = fields.dayOfMonth.includes(day);
  const dowMatch = fields.dayOfWeek.includes(dow);
  if (domAll && dowAll) return true;
  if (domAll) return dowMatch;
  if (dowAll) return domMatch;
  // Vixie cron: when both day fields are restricted a day matches if either does.
  return domMatch || dowMatch;
}

/**
 * First fire time strictly after `after` (UTC ISO), or `null` when the
 * expression never fires inside the scan window. Seconds are always zero.
 */
export function nextFireAt(cron: string, timezone: string, after: string): string | null {
  const parsed = parseCron(cron);
  if (!parsed.ok) return null;
  if (!isValidTimeZone(timezone)) return null;
  const afterMs = Date.parse(after);
  if (Number.isNaN(afterMs)) return null;
  const startLocal = localParts(timezone, afterMs);
  const startDay = Date.UTC(startLocal.year, startLocal.month - 1, startLocal.day);
  const fields = parsed.fields;
  for (let dayOffset = 0; dayOffset <= MAX_SCAN_DAYS; dayOffset += 1) {
    const dayDate = new Date(startDay + dayOffset * 86_400_000);
    const year = dayDate.getUTCFullYear();
    const month = dayDate.getUTCMonth() + 1;
    const day = dayDate.getUTCDate();
    if (!dayMatches(fields, year, month, day)) continue;
    for (const hour of fields.hour) {
      for (const minute of fields.minute) {
        const candidates = zonedTimeToUtc(timezone, year, month, day, hour, minute);
        for (const candidate of candidates) {
          if (candidate > afterMs) return new Date(candidate).toISOString();
        }
      }
    }
  }
  return null;
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

function formatHHMM(time: string): string {
  return time.trim();
}

/** Human readable summary for the Configuration card (`Schedule` row). */
export function describeSchedule(config: ScheduleTriggerConfig, cron: string): string {
  const tz = config.timezone;
  switch (config.preset) {
    case 'hourly': {
      const minute = config.minute ?? 0;
      return `Every hour at minute ${minute} (${tz})`;
    }
    case 'daily':
      return `Every day at ${formatHHMM(config.time ?? '09:00')} (${tz})`;
    case 'weekly': {
      const weekday = WEEKDAY_NAMES[config.weekday ?? 1] ?? 'Monday';
      return `Every week on ${weekday} at ${formatHHMM(config.time ?? '09:00')} (${tz})`;
    }
    default:
      return `${cron} · ${tz}`;
  }
}

/** Format an instant as `YYYY-MM-DD HH:mm` in the given time zone. */
export function formatLocalDateTime(iso: string, timeZone: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || !isValidTimeZone(timeZone)) return iso;
  const parts = localParts(timeZone, ms);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
}
