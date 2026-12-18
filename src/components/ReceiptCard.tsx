import { oddText, pts, timeOfDay } from '../lib/format';
import { locale, t } from '../lib/i18n';
import type { BetStatus } from '../lib/wallet';

export interface ReceiptItem {
  label: string;
  league: string;
  home: string;
  away: string;
  odds: number;
  stake: number;
}

export interface ReceiptData {
  items: ReceiptItem[];
  total: number;
  potential: number;
  combined?: number;
  /** Accepted through the confirmation step for odds the feed had not confirmed. */
  unconfirmed?: boolean;
  /** When the ticket was taken; a receipt opened later shows its own moment. */
  at?: number;
  /** A ticket read back after placement: its state replaces the "Confirmado" stamp. */
  status?: BetStatus;
}

const STAMPS: Record<BetStatus, { text: string; cls: string }> = {
  pending: { text: 'Em aberto', cls: 'stamp open' },
  won: { text: 'Ganha', cls: 'stamp won' },
  lost: { text: 'Perdida', cls: 'stamp lost' },
  cashed: { text: 'Fechada', cls: 'stamp cashed' },
  void: { text: 'Devolvida', cls: 'stamp cashed' },
};

export function ReceiptCard({ data, onClose }: { data: ReceiptData; onClose: () => void }) {
  const multiple = data.combined !== undefined;
  const at = new Date(data.at ?? Date.now());
  const stamp = data.status ? STAMPS[data.status] : null;
  const settled = data.status !== undefined && data.status !== 'pending';
  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <div className="backdrop" onClick={onClose} />
      <div className="sheet">
        <div className="grab" />
        <div className="receipt">
          <div className="receipt__head">
            <div>
              <div className="kicker">{t('BETBET · RECIBO')}</div>
              <div style={{ marginTop: 4, fontFamily: 'var(--mono)', fontSize: 10, color: '#8b98a5' }}>
                {multiple
                  ? t('Múltipla')
                  : data.items.length === 1
                    ? t('{n} seleção', { n: data.items.length })
                    : t('{n} seleções', { n: data.items.length })}{' '}
                ·{' '}
                {at.toLocaleDateString(locale(), {
                  timeZone: 'Europe/Lisbon',
                  day: '2-digit',
                  month: '2-digit',
                })}{' '}
                {timeOfDay(at.toISOString())}
              </div>
            </div>
            {stamp ? (
              <span className={stamp.cls}>{t(stamp.text)}</span>
            ) : data.unconfirmed ? (
              <span className="stamp warn">{t('Odds por confirmar')}</span>
            ) : (
              <span className="stamp">{t('Confirmado')}</span>
            )}
          </div>

          <div className="perf" />

          {data.items.map((item, i) => (
            <div key={`${item.label}-${i}`} style={{ marginBottom: 10 }}>
              <div className="hist__s" style={{ marginTop: 0 }}>
                {item.league} · {item.home} vs {item.away}
              </div>
              <div className="row" style={{ marginTop: 3 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{item.label}</span>
                <span className="spacer" />
                <span style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--lime)' }}>
                  {oddText(item.odds)}
                </span>
                {!multiple && (
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: '#8b98a5' }}>
                    · {item.stake} pts
                  </span>
                )}
              </div>
            </div>
          ))}

          <div className="perf" />

          {multiple && (
            <div className="summary__row">
              <span>{t('Odd combinada')}</span>
              <b>{oddText(data.combined ?? null)}</b>
            </div>
          )}
          <div className="summary__row">
            <span>{t('Total apostado')}</span>
            <b>{pts(data.total)} pts</b>
          </div>
          {(!settled || data.potential > 0) && (
            <div className="summary__row big" style={{ marginTop: 0 }}>
              <span>{settled ? t('Pago') : t('Retorno potencial')}</span>
              <b>{pts(data.potential)} pts</b>
            </div>
          )}

          <div className="barcode" />
        </div>

        <button type="button" className="cta" style={{ marginTop: 16 }} onClick={onClose}>
          {t('Fechar recibo')}
        </button>
      </div>
    </div>
  );
}
