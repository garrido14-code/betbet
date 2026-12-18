/**
 * The way in.
 *
 * There is no guest mode: a participant registers with a name, a unique
 * nickname and a PIN, and from then on logs in with the nickname and PIN. The
 * gate sits in front of the whole app so nothing can be played signed out.
 */

import { useEffect, useState, type FormEvent } from 'react';
import App from '../App';
import { setLang, t, useLang } from '../lib/i18n';
import { ApiError, holdSession, login, register, useAccount } from '../lib/account';
import { Onboarding } from './Onboarding';
import { createBackup, restoreBackup } from '../lib/backup';
import { pts } from '../lib/format';
import { loginBankDecision, noteConflict } from '../lib/sync';
import { closeTour, useTour } from '../lib/tour';
import { useWallet } from '../lib/wallet';

type Mode = 'register' | 'login';

const NICK = /^[A-Za-z0-9_.-]{3,16}$/;
const PIN = /^[0-9]{4,6}$/;

export function Gate() {
  const session = useAccount();
  const tour = useTour();
  // The tour comes before the way in: someone new reads it first, then makes
  // the account it tells them about.
  return (
    <>
      {session ? <App /> : <AuthScreen />}
      {tour && <Onboarding onDone={closeTour} />}
    </>
  );
}

function AuthScreen() {
  const lang = useLang();
  const wallet = useWallet();
  const [mode, setMode] = useState<Mode>('register');
  const [name, setName] = useState('');
  const [nickname, setNickname] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
  }, [mode]);

  const trimmedName = name.trim().replace(/\s+/g, ' ');
  const trimmedNick = nickname.trim();
  const ready =
    PIN.test(pin) &&
    NICK.test(trimmedNick) &&
    (mode === 'login' || trimmedName.length >= 2);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'register') {
        await register(trimmedName, trimmedNick, pin, createBackup());
        return;
      }
      // Read this device's bank before the session changes anything, so a
      // local bet placed while signed out is never replaced without a word.
      const local = createBackup();
      const remote = await login(trimmedNick, pin);
      if (remote) {
        if (loginBankDecision(local, remote) === 'adopt') {
          const restored = restoreBackup(remote);
          if (!restored.ok) setError(restored.error ?? t('A banca da conta não pôde ser lida'));
        } else {
          holdSession();
          noteConflict();
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível falar com o servidor'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="auth__brand">
        <span className="brand__mark">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M2 13h4l2.5-6.5L13 20l3-9 2 2h4"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <div>
          <h1>BetBet</h1>
          <p>{t('Liga de apostas simuladas entre amigos')}</p>
        </div>
        <div className="auth__lang" role="group" aria-label={t('Idioma')}>
          <button
            type="button"
            className={lang === 'pt' ? 'on' : ''}
            aria-pressed={lang === 'pt'}
            onClick={() => setLang('pt')}
          >
            PT
          </button>
          <button
            type="button"
            className={lang === 'en' ? 'on' : ''}
            aria-pressed={lang === 'en'}
            onClick={() => setLang('en')}
          >
            EN
          </button>
        </div>
      </div>

      <div className="auth__tabs">
        <button
          type="button"
          className={mode === 'register' ? 'on' : ''}
          onClick={() => setMode('register')}
        >
          {t('Criar conta')}
        </button>
        <button type="button" className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>
          {t('Entrar')}
        </button>
      </div>

      <form className="auth__card" onSubmit={submit}>
        {mode === 'register' && (
          <label className="field">
            <span>{t('Nome')}</span>
            <input
              className="inp"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('Como te chamas')}
              maxLength={24}
              autoComplete="name"
              required
            />
          </label>
        )}
        <label className="field">
          <span>Nickname</span>
          <input
            className="inp"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder={t('O nome no ranking')}
            maxLength={16}
            autoCapitalize="none"
            autoComplete="username"
            spellCheck={false}
            required
          />
        </label>
        <label className="field">
          <span>PIN</span>
          <input
            className="inp"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, ''))}
            placeholder={t('4 a 6 dígitos')}
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={6}
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            required
          />
        </label>

        {error && <p className="auth__error">{error}</p>}

        <button type="submit" className="cta" disabled={busy || !ready}>
          {busy ? t('A entrar…') : mode === 'register' ? t('Criar conta e entrar') : t('Entrar')}
        </button>

        <p className="auth__hint">
          {mode === 'register'
            ? t('A tua banca de {pts} pts sobe para a conta e passa a contar para o ranking.', {
                pts: pts(wallet.balance),
              })
            : t('Entrar traz para este dispositivo a banca guardada na conta.')}
        </p>
      </form>

      <div className="auth__rules">
        <b>{t('Como se joga')}</b>
        <span>{t('Todos começam com 100 pontos e apostam nos jogos reais que a app mostra.')}</span>
        <span>
          {t(
            'O XP é o lucro de cada bilhete dividido por 10: o ganho soma o prémio menos a aposta, o perdido desconta a aposta.',
          )}
        </span>
        <span>
          {t('Um bilhete anulado não conta. O XP pode ficar negativo. Sobe quem soma mais XP.')}
        </span>
      </div>
    </div>
  );
}
