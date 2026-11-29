import { describe, expect, it } from 'vitest';
import { wins as workerWins } from '../../worker/api.js';
import { wins as clientWins } from './wallet';

const MARKETS = [
  'home',
  'draw',
  'away',
  'over25',
  'under25',
  'btts',
  'bttsNo',
  'dc1x',
  'dc12',
  'dcx2',
  'hcpHome',
  'hcpAway',
  'homeOver15',
  'awayOver15',
] as const;

/**
 * The server decides legs and the client pays them, so the two rules must never
 * drift apart: the same final score has to mean the same thing on both sides.
 */
describe('market rule parity', () => {
  it('agrees on every market for every plausible score', () => {
    const mismatches = [];
    for (const market of MARKETS) {
      for (let gh = 0; gh <= 6; gh += 1) {
        for (let ga = 0; ga <= 6; ga += 1) {
          if (clientWins(market, gh, ga) !== workerWins(market, gh, ga)) {
            mismatches.push(`${market} ${gh}-${ga}`);
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('treats an unknown market as a loss on both sides', () => {
    expect(workerWins('estranho', 1, 0)).toBe(false);
    expect(clientWins('estranho' as never, 1, 0)).toBe(false);
  });
});
