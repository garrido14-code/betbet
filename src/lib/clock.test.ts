import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeServerNow, resetClock, serverNow } from './clock';

describe('the clock betting closes by', () => {
  afterEach(() => {
    resetClock();
    vi.useRealTimers();
  });

  it('is this device clock until a heartbeat arrives', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-06-01T19:58:00Z'));
    expect(serverNow()).toBe(Date.parse('2030-06-01T19:58:00Z'));
  });

  it('follows the referee once it has spoken', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-06-01T19:58:00Z'));
    // The phone is three minutes behind.
    observeServerNow(Date.parse('2030-06-01T20:01:00Z'));
    expect(serverNow()).toBe(Date.parse('2030-06-01T20:01:00Z'));
  });

  it('ignores a heartbeat without a usable clock', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-06-01T19:58:00Z'));
    observeServerNow(Number.NaN);
    observeServerNow(0);
    expect(serverNow()).toBe(Date.parse('2030-06-01T19:58:00Z'));
  });
});
