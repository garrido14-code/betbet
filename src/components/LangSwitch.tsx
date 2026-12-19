import { setLang, t, useLang } from '../lib/i18n';

/**
 * The PT/EN selector, shared by the entry screen and the app's top bar.
 * It reads and writes the same language store as the rest of the app.
 */
export function LangSwitch({ className = 'lang' }: { className?: string }) {
  const lang = useLang();
  return (
    <div className={className} role="group" aria-label={t('Idioma')}>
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
  );
}
