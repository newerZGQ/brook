import type { z } from 'zod';
import {
  githubTriggerConfigSchema,
  scheduleTriggerConfigSchema,
  type GithubTriggerConfig,
  type ScheduleTriggerConfig,
  type Trigger,
  type TriggerKind,
} from '@brook/contracts';
import {
  compileSchedule,
  describeSchedule,
  isValidTimeZone,
  nextFireAt,
  parseCron,
} from './trigger-cron.js';

/** Every payload-derived fragment that can reach a stored `reason` is truncated here. */
export const REASON_FRAGMENT_MAX = 200;

export function truncateForReason(value: string, max = REASON_FRAGMENT_MAX): string {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export interface TriggerKindValidation {
  ok: boolean;
  errors?: Array<{ field: string; reason: string; message: string }>;
  config?: unknown;
  cron?: string;
  next_fire_at?: string | null;
  summary?: string;
}

export interface TriggerKindDefinition<C = unknown> {
  readonly kind: TriggerKind;
  readonly label: string;
  readonly eventDriven: boolean;
  readonly configSchema: z.ZodType<C, z.ZodTypeDef, any>;
  validate(config: C, ctx: { now: string }): TriggerKindValidation;
}

const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/;

/**
 * Deterministic screen for regexes whose nested quantifiers can backtrack
 * catastrophically (for example `(a+)+`). Linear scan, no regex engine:
 * escapes and character classes are skipped, and a group is unsafe when it is
 * followed by a quantifier while its own body already contains one.
 */
export function hasNestedQuantifiedGroup(pattern: string): boolean {
  const stack: boolean[] = [];
  let index = 0;
  const quantifierAt = (at: number): number => {
    const ch = pattern[at];
    if (ch === '+' || ch === '*') return 1;
    if (ch === '{') {
      const close = pattern.indexOf('}', at);
      if (close === -1) return 0;
      const body = pattern.slice(at + 1, close);
      if (/^\d+(,\d*)?$/.test(body)) return close - at + 1;
    }
    return 0;
  };
  while (index < pattern.length) {
    const ch = pattern[index]!;
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '[') {
      index += 1;
      while (index < pattern.length && pattern[index] !== ']') {
        if (pattern[index] === '\\') index += 1;
        index += 1;
      }
      index += 1;
      continue;
    }
    if (ch === '(') {
      stack.push(false);
      index += 1;
      continue;
    }
    if (ch === ')') {
      const inner = stack.pop() ?? false;
      index += 1;
      const quantifiedLength = quantifierAt(index);
      if (quantifiedLength > 0) {
        if (inner) return true;
        index += quantifiedLength;
        if (stack.length > 0) stack[stack.length - 1] = true;
        continue;
      }
      if (inner && stack.length > 0) stack[stack.length - 1] = true;
      continue;
    }
    const quantifierLength = quantifierAt(index);
    if (quantifierLength > 0) {
      if (stack.length > 0) stack[stack.length - 1] = true;
      index += quantifierLength;
      continue;
    }
    index += 1;
  }
  return false;
}

export const scheduleKind: TriggerKindDefinition<ScheduleTriggerConfig> = {
  kind: 'schedule',
  label: 'Schedule',
  eventDriven: false,
  configSchema: scheduleTriggerConfigSchema,
  validate(config, ctx) {
    const compiled = compileSchedule(config);
    if (!compiled.ok) {
      return {
        ok: false,
        errors: [{ field: compiled.field, reason: compiled.reason, message: compiled.message }],
      };
    }
    const parsed = parseCron(compiled.cron);
    if (!parsed.ok) {
      return {
        ok: false,
        errors: [
          { field: 'schedule.cron', reason: 'invalid_cron', message: parsed.message },
        ],
      };
    }
    if (!isValidTimeZone(config.timezone)) {
      return {
        ok: false,
        errors: [
          {
            field: 'schedule.timezone',
            reason: 'invalid_timezone',
            message: 'Enter a valid IANA time zone.',
          },
        ],
      };
    }
    const nextFire = nextFireAt(compiled.cron, config.timezone, ctx.now);
    if (nextFire === null) {
      return {
        ok: false,
        errors: [
          {
            field: 'schedule.cron',
            reason: 'never_runs',
            message: 'This expression never runs.',
          },
        ],
      };
    }
    return {
      ok: true,
      config,
      cron: compiled.cron,
      next_fire_at: nextFire,
      summary: describeSchedule(config, compiled.cron),
    };
  },
};

export const githubKind: TriggerKindDefinition<GithubTriggerConfig> = {
  kind: 'github',
  label: 'GitHub event',
  eventDriven: true,
  configSchema: githubTriggerConfigSchema,
  validate(config) {
    const errors: Array<{ field: string; reason: string; message: string }> = [];
    const repository = (config.repository ?? '').trim();
    if (!repository) {
      errors.push({
        field: 'github.repository',
        reason: 'repository_required',
        message: 'Enter a repository as owner/repo.',
      });
    } else if (!REPOSITORY_PATTERN.test(repository)) {
      errors.push({
        field: 'github.repository',
        reason: 'invalid_repository',
        message: 'Enter a repository as owner/repo.',
      });
    }
    config.filters.forEach((filter, index) => {
      const field = `github.filters[${index}].value`;
      if (filter.field === 'is_draft' || filter.field === 'is_merged') {
        if (filter.value !== 'true' && filter.value !== 'false') {
          errors.push({
            field,
            reason: 'invalid_boolean_filter',
            message: 'Value must be true or false.',
          });
        }
        return;
      }
      if (filter.operator !== 'matches_regex') return;
      try {
        // eslint-disable-next-line no-new
        new RegExp(filter.value);
      } catch {
        errors.push({
          field,
          reason: 'invalid_regex',
          message: 'Enter a valid regular expression.',
        });
        return;
      }
      if (hasNestedQuantifiedGroup(filter.value)) {
        errors.push({
          field,
          reason: 'unsafe_regex',
          message: 'Enter a valid regular expression.',
        });
      }
    });
    if (errors.length > 0) return { ok: false, errors };
    return { ok: true, config: { ...config, repository } };
  },
};

export class TriggerKindRegistry {
  private readonly definitions = new Map<string, TriggerKindDefinition>();

  register(definition: TriggerKindDefinition): void {
    this.definitions.set(definition.kind, definition);
  }

  get(kind: string): TriggerKindDefinition | undefined {
    return this.definitions.get(kind);
  }

  list(): TriggerKindDefinition[] {
    return [...this.definitions.values()];
  }
}

/** The kind of a stored trigger; unknown kinds fall back to the schedule definition shape. */
export function kindOf(trigger: Trigger, kinds: TriggerKindRegistry): TriggerKindDefinition {
  const definition = kinds.get(trigger.kind);
  if (!definition) throw new Error(`unknown trigger kind: ${trigger.kind}`);
  return definition;
}
