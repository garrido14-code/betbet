import { unconfirmedOddsNote } from '../lib/freshness';
import { t } from '../lib/i18n';

/**
 * The feed has stopped confirming, so the odds may have moved. The bet is still
 * the player's call, but it takes this extra tap to accept it.
 */
export function ConfirmOdds({
  total,
  onCancel,
  onAccept,
}: {
  total: number;
  onCancel: () => void;
  onAccept: () => void;
}) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="confirm-odds-title">
      <div className="backdrop" onClick={onCancel} />
      <div className="sheet">
        <div className="grab" />
        <div className="kicker">{t('ODDS POR CONFIRMAR')}</div>
        <h3 className="confirm__title" id="confirm-odds-title">
          {t('Apostar mesmo assim?')}
        </h3>
        <p className="confirm__body">{unconfirmedOddsNote()}</p>
        {total > 0 && (
          <p className="confirm__body">
            {t('O bilhete leva {n} pts.', { n: total })}
          </p>
        )}
        <button type="button" className="cta" onClick={onAccept}>
          {t('Apostar mesmo assim')}
        </button>
        <button type="button" className="cta ghost" onClick={onCancel}>
          {t('Cancelar')}
        </button>
      </div>
    </div>
  );
}
