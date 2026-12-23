import { afterEach, describe, expect, it, vi } from 'vitest';
import { isInTheaters } from '../src/server/library/service.js';

describe('isInTheaters', () => {
  afterEach(() => vi.useRealTimers());
  const on = (day: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T12:00:00`) });

  it('is true from the theatrical date until the digital or disc release', () => {
    on('2026-12-23');
    const jumanji = { releaseDate: '2026-12-23', digitalRelease: '2027-02-10', physicalRelease: null };
    expect(isInTheaters(jumanji)).toBe(true);
    expect(isInTheaters({ ...jumanji, releaseDate: '2026-12-24' })).toBe(false); // not out yet
    expect(isInTheaters({ ...jumanji, digitalRelease: '2026-12-20' })).toBe(false); // already streaming
    expect(isInTheaters({ ...jumanji, digitalRelease: null, physicalRelease: '2026-12-23' })).toBe(false); // on disc today
  });

  it('with no digital or disc date, counts for 60 days after the theatrical date', () => {
    on('2026-12-23');
    expect(isInTheaters({ releaseDate: '2026-11-01' })).toBe(true);
    expect(isInTheaters({ releaseDate: '2026-09-01' })).toBe(false);
    expect(isInTheaters({ releaseDate: null })).toBe(false);
  });
});
