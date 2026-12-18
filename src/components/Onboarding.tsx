import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../lib/i18n';

const SLIDES = [
  {
    title: 'Pontos',
    body:
      'Começas com 100 pontos. Cada bilhete custa pontos e, se ganhar, traz pontos de volta. É um simulador entre amigos, sem dinheiro real.',
  },
  {
    title: 'Odds por confirmar',
    body:
      'Quando o servidor ainda não confirmou as odds, aparecem como "por confirmar". Podes apostar na mesma, mas tens de confirmar com um toque extra.',
  },
  {
    title: 'Conta e sincronização',
    body:
      'Cria conta com nome, nickname e PIN. A banca e o histórico sobem para o servidor e o XP vem dos bilhetes que ele fecha. Entras com nickname e PIN em qualquer telemóvel.',
  },
];

export function Onboarding({ onDone }: { onDone: () => void }) {
  useLang();
  const [index, setIndex] = useState(0);
  const tour = useRef<HTMLDialogElement>(null);
  const last = index === SLIDES.length - 1;

  // A modal dialog keeps the keyboard to itself: Tab stays in the tour, the
  // screen behind cannot be reached, and Escape closes it.
  useEffect(() => {
    const node = tour.current;
    if (!node) return;
    if (!node.open) node.showModal();
    const cancel = () => onDone();
    node.addEventListener('cancel', cancel);
    return () => node.removeEventListener('cancel', cancel);
  }, [onDone]);

  return (
    <dialog className="onboard" ref={tour} aria-labelledby="onboard-title">
      <div className="onboard__card">
        <div className="onboard__top">
          <span className="onboard__step">
            {index + 1}/{SLIDES.length}
          </span>
          <button type="button" className="onboard__skip" onClick={onDone}>
            {t('Saltar')}
          </button>
        </div>
        <h2 id="onboard-title" className="onboard__title">
          {t(SLIDES[index].title)}
        </h2>
        <p className="onboard__body">{t(SLIDES[index].body)}</p>
        <div className="onboard__dots" aria-hidden="true">
          {SLIDES.map((_, i) => (
            <span key={i} className={`onboard__dot ${i === index ? 'on' : ''}`} />
          ))}
        </div>
        <div className="onboard__actions">
          <button
            type="button"
            className="cta ghost"
            onClick={() => setIndex((i) => i - 1)}
            disabled={index === 0}
          >
            {t('Anterior')}
          </button>
          <button
            type="button"
            className="cta"
            onClick={() => (last ? onDone() : setIndex((i) => i + 1))}
          >
            {last ? t('Começar') : t('Seguinte')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
