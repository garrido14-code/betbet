import { useCallback, useEffect, useState } from 'react';
import { pushStatus, pushTest, useAccount } from '../lib/account';
import { sinceLabel } from '../lib/format';
import { disablePush, enablePush, pushState, reconcilePush, type PushState } from '../lib/webpush';

/** What the server knows about this account's phones, as one sentence. */
function deliveryLine(delivery: Awaited<ReturnType<typeof pushStatus>>): string {
  if (delivery.devices === 0) {
    return 'Este dispositivo ainda não está registado no servidor: os avisos não chegam.';
  }
  const count = `${delivery.devices} dispositivo${delivery.devices > 1 ? 's' : ''} registado${
    delivery.devices > 1 ? 's' : ''
  }`;
  if (delivery.lastAttemptAt === null) return `${count}. Ainda não houve envios.`;
  if (delivery.lastStatus === 'sent') {
    return `${count}. Último envio ${sinceLabel(delivery.lastAttemptAt)} · entregue.`;
  }
  return `${count}. O último envio ${sinceLabel(delivery.lastAttemptAt)} falhou${
    delivery.failures > 1 ? ` (${delivery.failures} seguidos)` : ''
  }.`;
}

/** Avisos de resultado no telefone, mesmo com o site fechado. */
export function PushAvisos() {
  const session = useAccount();
  const [state, setState] = useState<PushState>('off');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [trying, setTrying] = useState<'' | 'queue' | 'flush'>('');
  const [note, setNote] = useState('');
  const [delivery, setDelivery] = useState<Awaited<ReturnType<typeof pushStatus>> | null>(null);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    // Registering again is what keeps a rotated subscription from going silent.
    void reconcilePush()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => undefined);
    void pushStatus()
      .then((next) => {
        if (alive) setDelivery(next);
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
            : result.failed
              ? 'O serviço de notificações não aceitou o resumo. Fica guardado para uma nova tentativa no próximo minuto.'
              : 'Nenhum dispositivo recebeu. Confirma que os avisos estão activos neste telemóvel.',
        );
        // The attempt above just changed what the server knows.
        setDelivery(await pushStatus().catch(() => null));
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
              {delivery && <p className="muted">{deliveryLine(delivery)}</p>}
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
