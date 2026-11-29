import { describe, expect, it } from 'vitest';
import { editDistance, FUZZY_THRESHOLD, relaxedQueries, similarity } from '../src/server/library/fuzzy.js';

const close = (q: string, title: string) => similarity(q, title) >= FUZZY_THRESHOLD;

describe('typo-tolerant title matching', () => {
  it('counts edits, with a swap of neighbouring letters as one', () => {
    expect(editDistance('elmentary', 'elementary')).toBe(1);
    expect(editDistance('brekaing', 'breaking')).toBe(1);
    expect(editDistance('abc', 'xyz', 1)).toBe(2); // gives up past the limit
  });

  it('finds titles a letter or two off', () => {
    expect(close('abbot elmentary', 'Abbott Elementary')).toBe(true);
    expect(close('brekaing bad', 'Breaking Bad')).toBe(true);
    expect(close('padingtn', 'Paddington')).toBe(true);
    expect(close('the matrx', 'The Matrix')).toBe(true);
    expect(close('harry poter', "Harry Potter and the Philosopher's Stone")).toBe(true);
    expect(close('spiderman', 'Spider-Man')).toBe(true);
    expect(close('amelie', 'Amélie')).toBe(true);
    expect(close('elemn', 'Elementary')).toBe(true);
  });

  it('does not match titles that only share part of what was typed', () => {
    expect(close('abbot elmentary', 'Elementary')).toBe(false);
    expect(close('star wars', 'Star Trek')).toBe(false);
    expect(close('cat', 'Cars')).toBe(false);
  });

  it('ranks the closer title first', () => {
    expect(similarity('bluey', 'Bluey')).toBeGreaterThan(similarity('bluey', 'Blue'));
    expect(similarity('paddington', 'Paddington')).toBeGreaterThan(similarity('paddington', 'Paddington 2'));
  });

  it('loosens a query for a service that only matches word starts', () => {
    expect(relaxedQueries('abbot elmentary')).toEqual(['abb elm', 'elmentary', 'abbot']);
    expect(relaxedQueries('padingtn')).toEqual(['pad']);
  });
});
