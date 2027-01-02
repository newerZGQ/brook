/**
 * Compare library names without letting whitespace, case, or Unicode
 * compatibility forms create what looks like the same name.
 */
export function nameKey(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase();
}

/**
 * Suggest a copy name that does not collide with the given names. Callers
 * still enforce uniqueness on the server; this only produces a useful default.
 */
export function nextCopyName(baseName: string, existingNames: Iterable<string>): string {
  const taken = new Set<string>();
  for (const name of existingNames) taken.add(nameKey(name));
  let candidate = `${baseName} (copy)`;
  let index = 2;
  while (taken.has(nameKey(candidate))) {
    candidate = `${baseName} (copy ${index})`;
    index += 1;
  }
  return candidate;
}

/**
 * Default name for a workflow variant saved as a new library asset:
 * `<baseName> (variant)`, then `<baseName> (variant 2)`, `(variant 3)` ...
 */
export function nextVariantName(baseName: string, existingNames: Iterable<string>): string {
  const taken = new Set<string>();
  for (const name of existingNames) taken.add(nameKey(name));
  let candidate = `${baseName} (variant)`;
  let index = 2;
  while (taken.has(nameKey(candidate))) {
    candidate = `${baseName} (variant ${index})`;
    index += 1;
  }
  return candidate;
}
