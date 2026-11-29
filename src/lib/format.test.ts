import { describe, expect, it } from 'vitest';
import { sinceLabel } from './format';

const NOW = Date.parse('2026-11-29T12:00:00Z');

describe('sinceLabel', () => {
  it('handles a referee that never ran', () => {
    expect(sinceLabel(null, NOW)).toBe('ainda não correu');
  });

  it('counts minutes under an hour', () => {
    expect(sinceLabel(NOW - 20_000, NOW)).toBe('agora mesmo');
    expect(sinceLabel(NOW - 3 * 60_000, NOW)).toBe('há 3 min');
    expect(sinceLabel(NOW - 59 * 60_000, NOW)).toBe('há 59 min');
  });

  it('counts hours and days after that', () => {
    expect(sinceLabel(NOW - 2 * 3_600_000, NOW)).toBe('há 2 h');
    expect(sinceLabel(NOW - 125 * 60_000, NOW)).toBe('há 2 h 5 min');
    expect(sinceLabel(NOW - 26 * 3_600_000, NOW)).toBe('há 1 dia');
    expect(sinceLabel(NOW - 50 * 3_600_000, NOW)).toBe('há 2 dias');
  });

  it('never goes negative when the server clock is ahead', () => {
    expect(sinceLabel(NOW + 60_000, NOW)).toBe('agora mesmo');
  });
});
