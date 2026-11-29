import { describe, expect, it } from 'vitest';
import { d1Store } from './api.js';

/** Just enough of a D1 database to exercise schema readiness. */
function fakeDb({ columnPresent = true, alterFails = false } = {}) {
  const log = [];
  const db = {
    log,
    batch: async (statements) => {
      log.push(`batch:${statements.length}`);
      return [];
    },
    prepare(sql) {
      const run = async () => {
        if (/ALTER TABLE/i.test(sql)) {
          log.push('alter');
          if (alterFails) throw new Error('alter recusado');
        }
        return { meta: { changes: 1 } };
      };
      const all = async () => {
        if (/SELECT leg_fingerprint/i.test(sql)) {
          log.push('verify');
          if (!columnPresent) throw new Error('no such column: leg_fingerprint');
        }
        return { results: [] };
      };
      const statement = { bind: () => statement, run, all, first: async () => null };
      return statement;
    },
  };
  return db;
}

describe('schema readiness', () => {
  it('accepts a rejected ALTER once the column is proven usable', async () => {
    const db = fakeDb({ columnPresent: true, alterFails: true });
    await d1Store(db).ready();
    expect(db.log).toContain('alter');
    expect(db.log).toContain('verify');
  });

  it('refuses to serve requests when the column is missing', async () => {
    const db = fakeDb({ columnPresent: false, alterFails: true });
    await expect(d1Store(db).ready()).rejects.toThrow(/no such column/);
  });

  it('tries again on the next request after a failure', async () => {
    const db = fakeDb({ columnPresent: false, alterFails: true });
    const store = d1Store(db);
    await expect(store.ready()).rejects.toThrow();
    db.log.length = 0;
    await expect(store.ready()).rejects.toThrow();
    expect(db.log).toContain('alter');
  });
});
