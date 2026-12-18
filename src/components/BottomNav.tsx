import { t } from './../lib/i18n';
import type { Tab } from '../lib/tabs';
import { IconBall, IconChat, IconLive, IconSlip, IconTrophy, IconUser } from './Icons';

const ITEMS: Array<{ id: Tab; label: string; Icon: typeof IconBall }> = [
  { id: 'jogos', label: 'Jogos', Icon: IconBall },
  { id: 'vivo', label: 'Ao vivo', Icon: IconLive },
  { id: 'bilhete', label: 'Bilhete', Icon: IconSlip },
  { id: 'ranking', label: 'Ranking', Icon: IconTrophy },
  { id: 'sala', label: 'Sala', Icon: IconChat },
  { id: 'conta', label: 'Conta', Icon: IconUser },
];

export function BottomNav({
  tab,
  onChange,
  slipCount,
}: {
  tab: Tab;
  onChange: (tab: Tab) => void;
  slipCount: number;
}) {
  return (
    <nav className="nav">
      {ITEMS.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          className={tab === id ? 'on' : ''}
          onClick={() => onChange(id)}
          aria-label={label}
        >
          <Icon />
          <span>{t(label)}</span>
          {id === 'bilhete' && slipCount > 0 && <span className="badge-count">{slipCount}</span>}
        </button>
      ))}
    </nav>
  );
}
