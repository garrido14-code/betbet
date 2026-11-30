import { UNCONFIRMED_ODDS_NOTE } from '../lib/freshness';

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
        <div className="kicker">ODDS POR CONFIRMAR</div>
        <h3 className="confirm__title" id="confirm-odds-title">
          Apostar mesmo assim?
        </h3>
        <p className="confirm__body">{UNCONFIRMED_ODDS_NOTE}</p>
        {total > 0 && (
          <p className="confirm__body">
            O bilhete leva <b>{total} pts</b>.
          </p>
        )}
        <button type="button" className="cta" onClick={onAccept}>
          Apostar mesmo assim
        </button>
        <button type="button" className="cta ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
