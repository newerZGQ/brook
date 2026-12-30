import { describe, expect, it } from 'vitest';
import { matchesStartTerms, startSearchTerms } from '../src/service.js';

describe('start candidate search terms', () => {
  it('splits on whitespace and lowercases', () => {
    expect(startSearchTerms('  PRD   Review ')).toEqual(['prd', 'review']);
    expect(startSearchTerms('   ')).toEqual([]);
  });

  it('requires every term to match id, name or description', () => {
    const terms = startSearchTerms('prd review');
    expect(matchesStartTerms(terms, 'prd-review', 'PRD Review', 'Checks a PRD')).toBe(true);
    expect(matchesStartTerms(terms, 'prd-review', 'PRD Review', '')).toBe(true);
    expect(matchesStartTerms(terms, 'prd-draft', 'PRD Draft', 'Drafts a PRD')).toBe(false);
    expect(matchesStartTerms([], 'anything', 'Anything')).toBe(true);
  });
});
