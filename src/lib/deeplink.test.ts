import { describe, expect, it } from 'vitest';
import { betIdFrom } from './deeplink';

/**
 * A result notification carries the ticket it is about, so a tap opens that
 * ticket — and nothing else. The id comes from the outside, so junk is ignored.
 */
describe('betIdFrom', () => {
  it('reads the ticket of a notification link', () => {
    expect(betIdFrom('?bet=m-1733000000000-a1b2c')).toBe('m-1733000000000-a1b2c');
    expect(betIdFrom('?utm=x&bet=401-home-1733000000000-z9')).toBe('401-home-1733000000000-z9');
    expect(betIdFrom('?bet=%20733-home-1-ab%20')).toBe('733-home-1-ab');
  });

  it('has nothing to open without an id', () => {
    expect(betIdFrom('')).toBeNull();
    expect(betIdFrom('?bet=')).toBeNull();
    expect(betIdFrom('?day=20261203')).toBeNull();
  });

  it('refuses what the wallet never writes', () => {
    expect(betIdFrom('?bet=../../etc/passwd')).toBeNull();
    expect(betIdFrom('?bet=<script>')).toBeNull();
    expect(betIdFrom(`?bet=${'a'.repeat(81)}`)).toBeNull();
  });
});
