export const TZ = 'Europe/Lisbon';

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function todayLocal(): string {
  return dayFmt.format(new Date());
}

/** Lisbon calendar day (yyyy-mm-dd) of a timestamp. */
export function dayOf(ts: number): string {
  return dayFmt.format(new Date(ts));
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

export const ymd = (day: string): string => day.replace(/-/g, '');

export function timeOfDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return new Intl.DateTimeFormat('pt-PT', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function dayTitle(day: string): string {
  const today = todayLocal();
  if (day === today) return 'Hoje';
  if (day === addDays(today, 1)) return 'Amanhã';
  if (day === addDays(today, -1)) return 'Ontem';
  const d = new Date(`${day}T12:00:00Z`);
  const weekday = new Intl.DateTimeFormat('pt-PT', { timeZone: TZ, weekday: 'short' }).format(d);
  const num = new Intl.DateTimeFormat('pt-PT', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(d);
  return `${weekday.replace('.', '')} ${num}`;
}

export function dayChip(day: string): string {
  const today = todayLocal();
  if (day === today) return 'HOJE';
  if (day === addDays(today, 1)) return 'AMANHÃ';
  if (day === addDays(today, -1)) return 'ONTEM';
  const d = new Date(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat('pt-PT', { timeZone: TZ, day: '2-digit', month: '2-digit' })
    .format(d)
    .replace('/', '·');
}

export function kickoffRelative(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(ms)) return '';
  if (ms <= 0) return 'a começar';
  const min = Math.round(ms / 60000);
  if (min < 60) return `em ${min} min`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `em ${hours}h`;
  return `em ${Math.round(hours / 24)}d`;
}

/** "há 3 min" para um instante passado; usado na hora dos resultados. */
export function sinceLabel(at: number | null, now = Date.now()): string {
  if (at === null || !Number.isFinite(at)) return 'ainda não correu';
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return 'agora mesmo';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `há ${hours} h` : `há ${hours} h ${rest} min`;
  }
  const days = Math.floor(hours / 24);
  return `há ${days} dia${days === 1 ? '' : 's'}`;
}

export function signed(n: number, digits = 0): string {
  const v = n.toFixed(digits).replace('.', ',');
  return n > 0 ? `+${v}` : v;
}

export function pts(n: number): string {
  return new Intl.NumberFormat('pt-PT').format(Math.round(n));
}

export function xpFmt(n: number): string {
  return new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
}

export function oddText(v: number | null): string {
  return v === null ? '—' : v.toFixed(2).replace('.', ',');
}

/** ESPN form strings like "WWDLW" mapped to Portuguese result pills. */
export function formPills(form: string | null): Array<'V' | 'E' | 'D'> {
  if (!form) return [];
  return form
    .toUpperCase()
    .slice(0, 5)
    .split('')
    .map((c) => (c === 'W' ? 'V' : c === 'D' ? 'E' : 'D'))
    .reverse();
}
