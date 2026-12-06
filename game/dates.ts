/**
 * 桌子当地日期。日期一律写成 YYYYMMDD 字符串（字符串比大小 = 日期先后）。
 * 只用 Intl.DateTimeFormat({timeZone})，浏览器、Workers、Node 都支持。
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** 某个时刻在这个时区是哪一天（YYYYMMDD） */
export function localDay(tz: string, instantMs: number): string {
  let y = '';
  let m = '';
  let d = '';
  for (const p of formatter(tz).formatToParts(new Date(instantMs))) {
    if (p.type === 'year') y = p.value;
    else if (p.type === 'month') m = p.value;
    else if (p.type === 'day') d = p.value;
  }
  return `${y.padStart(4, '0')}${m}${d}`;
}

export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{8}$/.test(s)) return false;
  const t = Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  return fromUtc(t) === s;
}

function fromUtc(t: number): string {
  const d = new Date(t);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** 日期加减天数 */
export function addDays(day: string, n: number): string {
  return fromUtc(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8) + n));
}

/**
 * 这一天在这个时区结束的时刻（= 下一天当地第一刻，通常是当地 0 点，毫秒）。
 * 用二分找：当地日期第一次大于 day 的那一毫秒，夏令时跳过 0 点的时区也对。
 */
export function dayEnd(tz: string, day: string): number {
  const base = Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8) + 1);
  // 时区偏移在 -12h ～ +14h 之间：base-15h 一定还在 day 里，base+13h 一定已经过了 day
  let lo = base - 15 * 3_600_000;
  let hi = base + 13 * 3_600_000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDay(tz, mid) > day) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** 这一天在桌子当地是否已经过了半夜（可以结算了） */
export function midnightPassed(tz: string, day: string, nowMs: number): boolean {
  return localDay(tz, nowMs) > day;
}
