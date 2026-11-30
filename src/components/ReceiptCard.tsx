import { oddText, pts, timeOfDay } from '../lib/format';
import type { Match } from '../lib/types';

export interface ReceiptData {
  items: Array<{ label: string; match: Match; odds: number; stake: number }>;
  total: number;
  potential: number;
  combined?: number;
  /** Accepted through the confirmation step for odds the feed had not confirmed. */
  unconfirmed?: boolean;
}

export function ReceiptCard({ data, onClose }: { data: ReceiptData; onClose: () => void }) {
  const multiple = data.combined !== undefined;
  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <div className="backdrop" onClick={onClose} />
      <div className="sheet">
        <div className="grab" />
        <div className="receipt">
          <div className="receipt__head">
            <div>
              <div className="kicker">BETBET · RECIBO</div>
              <div style={{ marginTop: 4, fontFamily: 'var(--mono)', fontSize: 10, color: '#8b98a5' }}>
                {multiple ? 'Múltipla' : `${data.items.length} ${data.items.length === 1 ? 'seleção' : 'seleções'}`} ·{' '}
                {new Date().toLocaleDateString('pt-PT', {
                  timeZone: 'Europe/Lisbon',
                  day: '2-digit',
                  month: '2-digit',
                })}{' '}
                {timeOfDay(new Date().toISOString())}
              </div>
            </div>
            {data.unconfirmed ? (
              <span className="stamp warn">Odds por confirmar</span>
            ) : (
              <span className="stamp">Confirmado</span>
            )}
          </div>

          <div className="perf" />

          {data.items.map((item, i) => (
            <div key={`${item.label}-${i}`} style={{ marginBottom: 10 }}>
              <div className="hist__s" style={{ marginTop: 0 }}>
                {item.match.leagueAbbr} · {item.match.home.abbr} vs {item.match.away.abbr}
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
              <span>Odd combinada</span>
              <b>{oddText(data.combined ?? null)}</b>
            </div>
          )}
          <div className="summary__row">
            <span>Total apostado</span>
            <b>{pts(data.total)} pts</b>
          </div>
          <div className="summary__row big" style={{ marginTop: 0 }}>
            <span>Retorno potencial</span>
            <b>{pts(data.potential)} pts</b>
          </div>

          <div className="barcode" />
        </div>

        <button type="button" className="cta" style={{ marginTop: 16 }} onClick={onClose}>
          Fechar recibo
        </button>
      </div>
    </div>
  );
}
