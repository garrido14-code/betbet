/**
 * The room: one conversation for the whole league.
 *
 * It polls only while it is on screen and only for what is newer than the
 * newest message it holds, so a quiet room costs a couple of reads a minute and
 * nothing at all when the tab is hidden.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAccount } from '../lib/account';
import {
  CHAT_KEEP,
  CHAT_MAX,
  loadChat,
  mergeMessages,
  nextSince,
  sendChat,
  type ChatMessage,
} from '../lib/chat';
import { timeOfDay } from '../lib/format';
import { t } from '../lib/i18n';
import { IconRefresh } from './Icons';

const POLL_MS = 6000;
const KEEP = 60;
/** Ask for the room's depth about once a minute, not on every poll. */
const COUNT_EVERY = 10;
/** How close to the end the reader must be for new messages to follow. */
const FOLLOW_PX = 80;

/** The app's clock, not the device's: everyone reads the same hour. */
function clock(at: number) {
  return timeOfDay(new Date(at).toISOString());
}

export function Chat() {
  const session = useAccount();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  // The room's depth: it comes with the first poll, with every post, and then
  // about once a minute, so it follows what other people write.
  const [total, setTotal] = useState<number | null>(null);
  const since = useRef(0);
  const polls = useRef(0);
  const list = useRef<HTMLDivElement | null>(null);
  const follow = useRef(true);
  const mine = session?.player.nickname ?? '';

  const keep = useCallback((incoming: ChatMessage[]) => {
    setMessages((current) => mergeMessages(current, incoming, KEEP));
  }, []);

  const load = useCallback(
    async (fresh = false) => {
      const count = fresh || polls.current % COUNT_EVERY === 0;
      polls.current += 1;
      try {
        const body = await loadChat(since.current, count);
        keep(body.messages);
        since.current = nextSince(since.current, body.messages);
        if (body.total !== null) setTotal(body.total);
        setError('');
      } catch {
        setError(t('Sem ligação à sala.'));
      } finally {
        setLoading(false);
      }
    },
    [keep],
  );

  useEffect(() => {
    void load();
    const tick = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = window.setInterval(tick, POLL_MS);
    // Coming back to the tab should not wait for the next tick.
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  useEffect(() => {
    // The list scrolls itself, and only when the reader is already at the end:
    // opening the tab must never move the page under someone's finger.
    const node = list.current;
    if (!node || !follow.current) return;
    node.scrollTop = node.scrollHeight;
  }, [messages.length]);

  function trackScroll() {
    const node = list.current;
    if (!node) return;
    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < FOLLOW_PX;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = text.trim();
    if (body.length === 0 || sending) return;
    setSending(true);
    setError('');
    try {
      const reply = await sendChat(body);
      keep([reply.message]);
      setTotal(reply.total);
      since.current = nextSince(since.current, [reply.message]);
      setText('');
      follow.current = true;
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : t('Não foi possível enviar.'));
    } finally {
      setSending(false);
    }
  }

  return (
    <div>
      <section className="hero" style={{ marginTop: 4 }}>
        <div className="hero__top">
          <span className="kicker">{t('SALA DA LIGA')}</span>
          <button type="button" className="kicker__btn" onClick={() => void load(true)}>
            <IconRefresh /> {t('ATUALIZAR')}
          </button>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          {t(
            'Uma conversa para todos os participantes da liga. As mensagens ficam no servidor; o administrador pode apagar uma que não devia estar aqui.',
          )}
        </p>
        <p className="muted" style={{ marginTop: 8, fontSize: 12 }}>
          <b style={{ color: 'var(--lime)' }}>{total ?? CHAT_KEEP}</b>{' '}
          {total === null
            ? t('{n} mensagens no máximo', { n: total ?? CHAT_KEEP })
            : t('{n} de {total} mensagens', { n: total, total: CHAT_KEEP })}{' '}
          · {t('as mais antigas são apagadas')}
        </p>
      </section>

      <div
        ref={list}
        onScroll={trackScroll}
        style={{
          marginTop: 10,
          maxHeight: '52vh',
          overflowY: 'auto',
          border: '1px solid var(--line)',
          borderRadius: 12,
        }}
      >
        {loading && (
          <p className="muted" style={{ margin: '8px 0' }}>
            {t('A abrir a sala…')}
          </p>
        )}
        {!loading && messages.length === 0 && (
          <p className="muted" style={{ margin: '8px 0' }}>
            {t('Ainda ninguém disse nada. Abre a conversa.')}
          </p>
        )}
        {messages.map((message, index) => (
          <div
            key={message.id}
            style={{
              padding: '8px 12px',
              borderTop: index === 0 ? 'none' : '1px solid rgba(255,255,255,.07)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 2 }}>
              <b style={{ fontSize: 12 }}>
                @{message.nickname}
                {message.nickname === mine ? t(' (tu)') : ''}
              </b>
              <span className="muted" style={{ marginLeft: 'auto', fontSize: 11 }}>
                {clock(message.at)}
              </span>
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.35, overflowWrap: 'anywhere' }}>
              {message.body}
            </div>
          </div>
        ))}
      </div>

      {error && (
        <p className="muted" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}

      <form className="row" style={{ gap: 8, marginTop: 10 }} onSubmit={submit}>
        <input
          className="inp"
          style={{ flex: 1, minWidth: 0 }}
          value={text}
          maxLength={CHAT_MAX}
          placeholder={t('Escreve uma mensagem…')}
          aria-label={t('Mensagem')}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="kicker__btn" disabled={sending || text.trim().length === 0}>
          {sending ? t('A ENVIAR') : t('ENVIAR')}
        </button>
      </form>
    </div>
  );
}
