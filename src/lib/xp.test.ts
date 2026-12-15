import { describe, expect, it } from 'vitest';
import { closeEstimate, ticketXp, usesProfitRule, weekKeyOf } from './xp';

const BEFORE = Date.parse('2026-12-16T12:00:00Z');
const AFTER = Date.parse('2026-12-23T12:00:00Z');

describe('weekly XP preview', () => {
  it('finds the Monday of the Lisbon week', () => {
    expect(weekKeyOf(Date.parse('2026-12-16T12:00:00Z'))).toBe('2026-12-14');
    // Sunday 23:30 in Lisbon is still the old week; 00:30 Monday is the new one.
    expect(weekKeyOf(Date.parse('2026-12-20T23:30:00Z'))).toBe('2026-12-14');
    expect(weekKeyOf(Date.parse('2026-12-21T00:30:00Z'))).toBe('2026-12-21');
  });

  it('switches to the profit rule on 21 December', () => {
    expect(usesProfitRule(BEFORE)).toBe(false);
    expect(usesProfitRule(AFTER)).toBe(true);
  });

  it('pays the old rule before the profit week', () => {
    expect(ticketXp('won', 10, 2, BEFORE)).toBe(2);
    expect(ticketXp('lost', 10, 2, BEFORE)).toBe(0);
  });

  it('pays the profit divided by 10 under the new rule', () => {
    expect(ticketXp('won', 10, 2, AFTER)).toBe(1);
    expect(ticketXp('lost', 10, 2, AFTER)).toBe(-1);
    expect(ticketXp('won', 25, 1.8, AFTER)).toBe(2);
    expect(ticketXp('lost', 25, 1.8, AFTER)).toBe(-2.5);
  });

  it('ignores a stake that is zero or not valid', () => {
    expect(ticketXp('won', 0, 2, AFTER)).toBe(0);
    expect(ticketXp('lost', 0, 2, AFTER)).toBe(0);
  });

  it('estimates the close from the last kick-off', () => {
    const at = closeEstimate(['2026-12-16T18:00:00Z', '2026-12-16T20:00:00Z']);
    expect(at).toBe(Date.parse('2026-12-16T23:00:00Z'));
    expect(closeEstimate([], 42)).toBe(42);
    expect(closeEstimate(['not a date'], 42)).toBe(42);
  });
});
