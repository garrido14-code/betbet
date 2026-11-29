import { describe, expect, it } from 'vitest';
import { fingerprint } from './backup';
import { describeSync, loginBankDecision } from './sync';

const bankWith = (bets: Array<Record<string, unknown>>) =>
  JSON.stringify({ app: 'betbet', version: 1, at: '2026-11-26T10:00:00.000Z', wallet: { balance: 100, bets }, progress: {} });

const bet = (placedAt: number, settledAt: number | null = null) => ({ id: `b-${placedAt}`, placedAt, settledAt });

describe('describeSync', () => {
  it('reports everything settled when both sides match', () => {
    expect(describeSync('same', 'same', 'same')).toBe('in-sync');
  });

  it('pushes when the account has no bank yet', () => {
    expect(describeSync('local', null, null)).toBe('push');
  });

  it('pulls when only the other device changed', () => {
    expect(describeSync('old', 'old', 'new')).toBe('pull');
  });

  it('pushes when only this device changed', () => {
    expect(describeSync('new', 'old', 'old')).toBe('push');
  });

  it('asks when both sides changed', () => {
    expect(describeSync('mine', 'old', 'theirs')).toBe('conflict');
  });

  it('asks on first contact when both sides already have a bank', () => {
    expect(describeSync('mine', null, 'theirs')).toBe('conflict');
  });
});

describe('login bank decision', () => {
  it('asks when the local bank holds a ticket the account does not have', () => {
    const local = bankWith([bet(1500)]);
    const remote = bankWith([bet(500), bet(1000, 2000)]);
    expect(loginBankDecision(local, remote)).toBe('ask');
  });

  it('asks before replacing a local bank with newer bets', () => {
    const local = bankWith([bet(2000)]);
    const remote = bankWith([bet(1000)]);
    expect(loginBankDecision(local, remote)).toBe('ask');
  });

  it('adopts an account bank that is at least as recent', () => {
    const local = bankWith([bet(1000)]);
    const remote = bankWith([bet(1000, 2000)]);
    expect(loginBankDecision(local, remote)).toBe('adopt');
  });

  it('adopts when the account has no bank yet', () => {
    expect(loginBankDecision(bankWith([bet(2000)]), null)).toBe('adopt');
  });
});

describe('fingerprint', () => {
  const bank = (balance: number, at: string) =>
    JSON.stringify({ app: 'betbet', version: 1, at, wallet: { balance, bets: [] }, progress: {} });

  it('ignores the timestamp so the same bank compares equal', () => {
    expect(fingerprint(bank(100, '2026-11-26T10:00:00.000Z'))).toBe(
      fingerprint(bank(100, '2026-11-26T11:30:00.000Z')),
    );
  });

  it('still notices a different bank', () => {
    expect(fingerprint(bank(100, 'x'))).not.toBe(fingerprint(bank(130, 'x')));
  });

  it('leaves unparsable text alone', () => {
    expect(fingerprint('not json')).toBe('not json');
  });
});
