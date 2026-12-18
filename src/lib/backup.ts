/**
 * Backup and restore of everything the app keeps on this device.
 *
 * The payload is plain JSON so it can be shared as a text file, pasted back in
 * and inspected by hand. It is also exactly what syncs to the account, so it
 * carries the notice box too: the news survives a reinstall. Restores validate
 * every field before touching state, so a truncated or foreign file never
 * half-applies.
 */

import { t } from './i18n';
import { adoptNotices, noticesSnapshot } from './notices';
import { adoptProgress, progressSnapshot, validateProgress } from './progress';
import { adoptWallet, validateWallet, walletSnapshot } from './wallet';

export const BACKUP_APP = 'betbet';
export const BACKUP_VERSION = 1;

export interface RestoreResult {
  ok: boolean;
  error?: string;
  bets?: number;
  balance?: number;
  at?: string;
}

export function createBackup(now = new Date()): string {
  return JSON.stringify(
    {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      at: now.toISOString(),
      wallet: walletSnapshot(),
      progress: progressSnapshot(),
      // The box travels with the bank, so a reinstall does not lose the news.
      notices: noticesSnapshot(),
    },
    null,
    2,
  );
}

/**
 * The same backup without its timestamp, for comparing two snapshots.
 *
 * Two devices with identical banks must produce the same fingerprint even
 * though `createBackup` stamps a fresh `at` on every call; without this the
 * sync would never recognise its own last payload.
 */
export function fingerprint(payload: string): string {
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    delete parsed.at;
    return JSON.stringify(parsed);
  } catch {
    return payload;
  }
}

export function restoreBackup(text: string): RestoreResult {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: t('Backup inválido: não é JSON') };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: t('Backup inválido') };
  }
  if (parsed.app !== BACKUP_APP) {
    return { ok: false, error: t('Este ficheiro não é um backup da BetBet') };
  }
  if (typeof parsed.version === 'number' && parsed.version > BACKUP_VERSION) {
    return { ok: false, error: t('Backup criado por uma versão mais recente') };
  }

  const wallet = validateWallet(parsed.wallet);
  if (!wallet) return { ok: false, error: t('Banca inválida no backup') };

  const progress = validateProgress(parsed.progress ?? {});
  if (!progress) return { ok: false, error: t('Progresso inválido no backup') };

  adoptWallet(wallet);
  adoptProgress(progress);
  // Absent in older backups: the local box is then left alone. A notice for a
  // ticket the restored bank does not have would open nothing, so it goes.
  adoptNotices(
    parsed.notices,
    new Set(wallet.bets.map((bet) => bet.id)),
  );

  return {
    ok: true,
    bets: wallet.bets.length,
    balance: wallet.balance,
    at: typeof parsed.at === 'string' ? parsed.at : undefined,
  };
}

/** Suggested file name for the shared backup. */
export function backupFileName(now = new Date()): string {
  return `betbet-backup-${now.toISOString().slice(0, 10)}.json`;
}
