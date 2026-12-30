import { randomBytes } from 'node:crypto';
import { nameKey, nextCopyName } from '@brook/contracts';
import { badRequest } from './errors.js';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Readable id stem for a library name. Names outside Latin script (or names
 * that are all punctuation) produce an empty stem; callers then fall back to
 * a type prefix plus random characters.
 */
export function slugifyId(name: string, maxLength = 60): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}

export { nextCopyName };

/** A trimmed display name, or the input untouched when it is not a string. */
export function trimNameInput<T>(input: T): T {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  if (typeof record.name !== 'string') return input;
  return { ...record, name: record.name.trim() } as T;
}

/**
 * Generate a library id from a name. A free ASCII slug is used directly so
 * ids stay readable; otherwise a short random suffix is appended, and names
 * without an ASCII stem use `<prefix>-<random>`.
 */
export async function generateLibraryId(options: {
  prefix: string;
  name: string;
  exists: (id: string) => Promise<boolean>;
  /** Maximum generated id length. Defaults to 60. */
  maxLength?: number;
}): Promise<string> {
  const maxLength = options.maxLength ?? 60;
  const slug = slugifyId(options.name, maxLength);
  if (slug && !(await options.exists(slug))) return slug;
  const suffixLength = 7;
  const base = (slug || options.prefix)
    .slice(0, Math.max(1, maxLength - suffixLength))
    .replace(/-+$/g, '');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `${base}-${randomBytes(3).toString('hex')}`;
    if (
      candidate.length <= maxLength &&
      ID_PATTERN.test(candidate) &&
      !(await options.exists(candidate))
    ) {
      return candidate;
    }
  }
  throw new Error(`could not allocate a unique ${options.prefix} id`);
}

/** Reject a name that another library entry already uses. */
export function assertUniqueName(
  kind: string,
  name: string,
  existing: Array<{ id: string; name: string }>,
  selfId?: string,
): void {
  const key = nameKey(name);
  const clash = existing.find((item) => item.id !== selfId && nameKey(item.name) === key);
  if (clash) throw badRequest(`${kind} name already exists: ${name}`);
}

/**
 * Fill in a missing id on a create payload. Validation still owns the rest of
 * the payload, so a payload without a usable name is returned for validation
 * to reject with its normal schema errors.
 */
export async function withGeneratedId(
  input: unknown,
  options: { prefix: string; exists: (id: string) => Promise<boolean>; maxLength?: number },
): Promise<unknown> {
  const trimmed = trimNameInput(input);
  if (!trimmed || typeof trimmed !== 'object' || Array.isArray(trimmed)) return trimmed;
  const record = trimmed as Record<string, unknown>;
  const rawId = typeof record.id === 'string' ? record.id.trim() : '';
  if (rawId) return rawId === record.id ? trimmed : { ...record, id: rawId };
  const name = typeof record.name === 'string' ? record.name : '';
  if (!name) return trimmed;
  const id = await generateLibraryId({
    prefix: options.prefix,
    name,
    exists: options.exists,
    ...(options.maxLength !== undefined ? { maxLength: options.maxLength } : {}),
  });
  return { ...record, id };
}

export function matchesLibraryIdPattern(id: string): boolean {
  return ID_PATTERN.test(id);
}
