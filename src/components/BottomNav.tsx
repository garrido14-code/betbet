import { IconBall, IconChat, IconLive, IconSlip, IconTrophy, IconUser } from './Icons';

export type Tab = 'jogos' | 'vivo' | 'bilhete' | 'ranking' | 'sala' | 'conta';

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
          <span>{label}</span>
          {id === 'bilhete' && slipCount > 0 && <span className="badge-count">{slipCount}</span>}
        </button>
      ))}
    </nav>
  );
}
