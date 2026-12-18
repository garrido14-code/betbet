import { sinceLabel } from '../lib/format';
import { t } from '../lib/i18n';
import type { Notice } from '../lib/notices';

/** The box itself: everything the phone was told, whether or not it rang. */
export function NoticesSheet({
  items,
  onClose,
  onOpenBet,
}: {
  items: Notice[];
  onClose: () => void;
  onOpenBet: (betId: string) => void;
}) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={t('Avisos')}>
      <div className="backdrop" onClick={onClose} />
      <div className="sheet">
        <div className="grab" />
        <div className="sheet-head">
          <div>
            <div className="kicker">{t('BETBET · AVISOS')}</div>
            <div className="hist__t" style={{ marginTop: 4 }}>
              {items.length === 0
                ? t('Sem avisos')
                : items.length === 1
                  ? t('{n} aviso guardado', { n: items.length })
                  : t('{n} avisos guardados', { n: items.length })}
            </div>
          </div>
          <button type="button" className="sheet-x" aria-label={t('Fechar avisos')} onClick={onClose}>
            ✕
          </button>
        </div>

        {items.length === 0 ? (
          <p className="muted">
            {t(
              'Quando um bilhete fechar, uma perna for anulada ou uma múltipla mudar de odd, o aviso fica aqui — mesmo que o telemóvel não toque.',
            )}
          </p>
        ) : (
          <div>
            {items.map((notice) => (
              <button
                type="button"
                className="notice"
                key={notice.id}
                onClick={() => onOpenBet(notice.betId)}
              >
                <span className={`notice__dot ${notice.kind}`} />
                <span className="notice__main">
                  <span className="notice__t">{notice.title}</span>
                  <span className="notice__s">{notice.body}</span>
                  <span className="notice__when">{sinceLabel(notice.at)}</span>
                </span>
                <span className="notice__go" aria-hidden="true">
                  ›
                </span>
              </button>
            ))}
          </div>
        )}

        <button type="button" className="cta" style={{ marginTop: 16 }} onClick={onClose}>
          {t('Fechar')}
        </button>
      </div>
    </div>
  );
}
