import { getLang, locale, t } from './i18n';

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
  return new Intl.DateTimeFormat(locale(), {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function dayTitle(day: string): string {
  const today = todayLocal();
  if (day === today) return t('Hoje');
  if (day === addDays(today, 1)) return t('Amanhã');
  if (day === addDays(today, -1)) return t('Ontem');
  const d = new Date(`${day}T12:00:00Z`);
  const weekday = new Intl.DateTimeFormat(locale(), { timeZone: TZ, weekday: 'short' }).format(d);
  const num = new Intl.DateTimeFormat(locale(), { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(d);
  return `${weekday.replace('.', '')} ${num}`;
}

export function dayChip(day: string): string {
  const today = todayLocal();
  if (day === today) return t('HOJE');
  if (day === addDays(today, 1)) return t('AMANHÃ');
  if (day === addDays(today, -1)) return t('ONTEM');
  const d = new Date(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat(locale(), { timeZone: TZ, day: '2-digit', month: '2-digit' })
    .format(d)
    .replace('/', '·');
}

export function kickoffRelative(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(ms)) return '';
  if (ms <= 0) return t('a começar');
  const min = Math.round(ms / 60000);
  if (min < 60) return t('em {n} min', { n: min });
  const hours = Math.round(min / 60);
  if (hours < 24) return t('em {h}h', { h: hours });
  return t('em {d}d', { d: Math.round(hours / 24) });
}

/** "há 3 min" para um instante passado; usado na hora dos resultados. */
export function sinceLabel(at: number | null, now = Date.now()): string {
  if (at === null || !Number.isFinite(at)) return t('ainda não correu');
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return t('agora mesmo');
  if (minutes < 60) return t('há {n} min', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? t('há {h} h', { h: hours }) : t('há {h} h {m} min', { h: hours, m: rest });
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? t('há {n} dia', { n: days }) : t('há {n} dias', { n: days });
}

/** Decimal separator of the language: 1,31 in Portuguese, 1.31 in English. */
export function decimal(value: string): string {
  return getLang() === 'pt' ? value.replace('.', ',') : value;
}

export function signed(n: number, digits = 0): string {
  const v = decimal(n.toFixed(digits));
  return n > 0 ? `+${v}` : v;
}

export function pts(n: number): string {
  return new Intl.NumberFormat(locale()).format(Math.round(n));
}

export function xpFmt(n: number): string {
  return new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
}

export function oddText(v: number | null): string {
  return v === null ? '—' : decimal(v.toFixed(2));
}

/** ESPN form strings like "WWDLW" mapped to the language's result pills. */
export function formPills(form: string | null): Array<'V' | 'E' | 'D'> {
  if (!form) return [];
  return form
    .toUpperCase()
    .slice(0, 5)
    .split('')
    .map((c) => (c === 'W' ? 'V' : c === 'D' ? 'E' : 'D'))
    .reverse();
}
