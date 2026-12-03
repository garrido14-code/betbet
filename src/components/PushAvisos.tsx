import { useCallback, useEffect, useState } from 'react';
import { pushTest, useAccount } from '../lib/account';
import { disablePush, enablePush, pushState, type PushState } from '../lib/webpush';

/** Avisos de resultado no telefone, mesmo com o site fechado. */
export function PushAvisos() {
  const session = useAccount();
  const [state, setState] = useState<PushState>('off');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [trying, setTrying] = useState<'' | 'queue' | 'flush'>('');
  const [note, setNote] = useState('');

  useEffect(() => {
    let alive = true;
    void pushState()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [session?.accountId]);

  const toggle = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setState(state === 'on' ? await disablePush() : await enablePush());
    } catch {
      setError('Não foi possível activar os avisos neste browser.');
      setState(await pushState().catch((): PushState => 'unsupported'));
    } finally {
      setBusy(false);
    }
  }, [state]);

  const rehearse = useCallback(async (step: 'queue' | 'flush') => {
    setTrying(step);
    setNote('');
    try {
      const result = await pushTest(step);
      if (step === 'queue') {
        setNote(
          result.queued
            ? `${result.queued} avisos guardados. Não deve chegar nada ao telemóvel agora.`
            : 'Não ficou nada guardado. Tenta outra vez.',
        );
      } else {
        setNote(
          result.sent
            ? `Resumo enviado para ${result.sent} dispositivo${result.sent > 1 ? 's' : ''}. Deve ter chegado uma só notificação.`
            : 'Nenhum dispositivo recebeu. Confirma que os avisos estão activos neste telemóvel.',
        );
      }
    } catch {
      setNote('Não foi possível completar o teste. Tenta outra vez.');
    } finally {
      setTrying('');
    }
  }, []);

  if (!session) return null;

  return (
    <>
      <div className="sec">
        <h2>Avisos de resultado</h2>
        <span className="line" />
      </div>
      <p className="muted">
        Quando um bilhete fecha, o telemóvel avisa-te mesmo com o site fechado. Os avisos são deste
        dispositivo e podem ser desligados aqui a qualquer momento.
      </p>
      {state === 'unsupported' ? (
        <p className="muted">
          Este browser não suporta avisos. No Android instala o site pelo Chrome (menu › Instalar app);
          no iPhone tens de o pôr no ecrã inicial (Safari › Partilhar › Adicionar ao ecrã inicial, iOS
          16.4 ou mais recente). A app Android (APK) não recebe estes avisos.
        </p>
      ) : (
        <>
          <button
            type="button"
            className="cta ghost sync-btn"
            disabled={busy || state === 'blocked' || state === 'unavailable'}
            onClick={() => void toggle()}
          >
            {busy ? 'A configurar…' : state === 'on' ? 'Desactivar avisos' : 'Activar avisos'}
          </button>
          {state === 'blocked' && (
            <p className="muted">
              Os avisos estão bloqueados para este site. Autoriza-os nas definições do browser e
              recarrega a página.
            </p>
          )}
          {state === 'unavailable' && (
            <p className="muted">O servidor ainda não tem as chaves de aviso configuradas.</p>
          )}
          {error && <p className="muted">{error}</p>}
          {state === 'on' && (
            <>
              <div className="sec">
                <h2>Experimentar</h2>
                <span className="line" />
              </div>
              <p className="muted">
                Guarda três avisos de exemplo como se fosse noite dentro — não deve chegar nada —
                e depois manda o resumo da manhã, que deve chegar como uma só notificação.
              </p>
              <button
                type="button"
                className="cta ghost sync-btn"
                disabled={trying !== ''}
                onClick={() => void rehearse('queue')}
              >
                {trying === 'queue' ? 'A guardar…' : 'Guardar como durante a noite'}
              </button>
              <button
                type="button"
                className="cta ghost sync-btn"
                disabled={trying !== ''}
                onClick={() => void rehearse('flush')}
              >
                {trying === 'flush' ? 'A enviar…' : 'Enviar o resumo agora'}
              </button>
              {note && <p className="muted">{note}</p>}
            </>
          )}
        </>
      )}
    </>
  );
}
