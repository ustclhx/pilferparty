/**
 * 桌子页的局面：把结算结果、座位排行榜、名册和今天已出手的榜拼成页面要显示的样子。纯函数，不碰网络。
 * 礼物怎么抽、日期怎么算、人数上限都直接用 game/（和夜里结算同一份代码），这里不重写任何规则。
 */
import {
  CATALOG,
  FINAL_DAY,
  MAX_STEALS,
  MIN_PLAYERS,
  addDays,
  dailyGift,
  giftInstanceId,
  joinGift,
  localDay,
  seatLimit,
  type Gift,
  type HeldGift,
  type TableState,
} from '../game/index.ts';
import { SEAT_EPOCH } from '../settle/adapter.ts';

export { SEAT_EPOCH };

/** 座位榜、已出手榜的一行（访客看到的：没有玩家编号，只有名字、分数、是不是自己） */
export interface BoardRow {
  name: string;
  score: number;
  me?: boolean;
}

export interface SeatView {
  /** 玩家编号（结算里的 entry）；名册里对不上的（还没结算、自己又没入座的围观者看不到）是 null */
  entry: string | null;
  name: string;
  /** 入座时刻（座位榜的分数，秒，相对 SEAT_EPOCH） */
  secs: number;
  me: boolean;
  /** 手里那件；不知道（entry 不明且还没结算过）是 null */
  gift: HeldGift | null;
  /** 今天这个座位还没拆的那件（清单 id）；已出手、不在出手阶段、不知道 entry 时为 null */
  today: string | null;
  /** 今天已出手 */
  moved: boolean;
}

export type Phase =
  /** 正常：今天可以拆或抢 */
  | 'open'
  /** 不到 MIN_PLAYERS 人：等人 */
  | 'waiting'
  /** 当地已过半夜，昨晚还没结算出来 */
  | 'counting'
  /** 平安夜结算完了，最终结果 */
  | 'final';

export interface TableView {
  table: string;
  tz: string;
  /** 桌子当地今天 YYYYMMDD */
  today: string;
  /** 第几天（建桌那天是第 1 天） */
  dayNo: number;
  phase: Phase;
  limit: number;
  seats: SeatView[];
  /** 座位榜上坐不进来的（超出人数上限） */
  overflow: SeatView[];
  me: SeatView | null;
  movedCount: number;
  state: TableState | null;
}

/** 名册（选择统计 k:<桌号>-seats 的 roster 题）的选项：`<入座秒数>-<玩家编号>` */
export const rosterChoice = (secs: number, entry: string): string => `${secs}-${entry}`;

export function parseRoster(choices: Iterable<string>): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const c of choices) {
    const m = /^(\d{1,9})-([a-z0-9_]{4,40})$/.exec(c);
    if (!m) continue;
    const secs = Number(m[1]);
    out.set(secs, [...(out.get(secs) ?? []), m[2]!].sort());
  }
  return out;
}

export const seatSecs = (now: number): number => Math.max(0, Math.floor((now - SEAT_EPOCH) / 1000));

/** 两个 YYYYMMDD 之间差几天 */
export function daysBetween(a: string, b: string): number {
  const t = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
  return Math.round((t(b) - t(a)) / 86_400_000);
}

export interface BuildInput {
  table: string;
  tz: string;
  /** 建桌时刻（毫秒） */
  created: number;
  now: number;
  state: TableState | null;
  seats: BoardRow[];
  roster: Iterable<string>;
  /** 本人的玩家编号（没有就不传） */
  me?: string | null;
  acted: BoardRow[];
  catalog?: readonly Gift[];
}

export function buildTable(i: BuildInput): TableView {
  const catalog = i.catalog ?? CATALOG;
  const today = localDay(i.tz, i.now);
  const firstDay = localDay(i.tz, i.created);
  const state = i.state;
  const pendingDay = state ? addDays(state.day, 1) : firstDay;
  const limit = seatLimit(state?.big ?? false);
  const roster = parseRoster(i.roster);
  const stateSeat = new Map((state?.seats ?? []).map((s) => [s.entry, s]));
  // 已出手榜交的分 = 入座秒数；同一秒入座的两个人再按名字分开
  const movedKeys = new Set(i.acted.map((r) => `${r.score}|${r.name}`));

  // 座位榜按入座先后（和结算一样：入座时刻，再按编号）；同一秒入座的几个人按名册里的编号依次对上
  const rows = i.seats
    .filter((r) => Number.isFinite(r.score))
    .slice()
    .sort((a, b) => a.score - b.score);
  // 同一秒入座的一组：名册里这一秒的编号够数，就按编号依次对上（入座玩家都拿得到完整名册）。
  // 不够数（名册只给答过名册题的人看，访客拿不到；或只补到自己那条），依次：
  //   本人那行绑本人编号 → 按名字认结算里这一秒的座位 → 剩下的行和剩下的已知编号（名册 + 结算）一样多就按顺序对上；
  //   不一样多：名册里有的编号按顺序对上，还没认上的结算座位照结算显示（下面补上），同样多的榜单行不再重复算，其余是新座位（编号未知）。
  const secsOf = (joined: number) => Math.floor((joined - SEAT_EPOCH) / 1000);
  const groups = new Map<number, BoardRow[]>();
  for (const r of rows) groups.set(r.score, [...(groups.get(r.score) ?? []), r]);
  const entryOf = new Map<BoardRow, string | null>();
  const covered = new Set<BoardRow>();
  for (const [secs, group] of groups) {
    const ids = roster.get(secs) ?? [];
    if (ids.length >= group.length) {
      group.forEach((r, k) => entryOf.set(r, ids[k]!));
      continue;
    }
    const settled = (state?.seats ?? []).filter((s) => secsOf(s.joined) === secs);
    const taken = new Set<string>();
    const bind = (r: BoardRow, entry: string) => {
      entryOf.set(r, entry);
      taken.add(entry);
    };
    const mine = group.find((r) => r.me);
    if (mine && i.me && (ids.includes(i.me) || settled.some((s) => s.entry === i.me))) bind(mine, i.me);
    for (const r of group) {
      if (entryOf.has(r)) continue;
      const hit = settled.find((s) => !taken.has(s.entry) && s.name === r.name);
      if (hit) bind(r, hit.entry);
    }
    const left = group.filter((r) => !entryOf.has(r));
    const known = [...new Set([...ids, ...settled.map((s) => s.entry)])].filter((e) => !taken.has(e)).sort();
    if (left.length === known.length) {
      left.forEach((r, k) => bind(r, known[k]!));
      continue;
    }
    const fromRoster = ids.filter((e) => !taken.has(e));
    left.forEach((r, k) => (k < fromRoster.length ? bind(r, fromRoster[k]!) : entryOf.set(r, null)));
    const unseen = settled.filter((s) => !taken.has(s.entry)).length;
    for (const r of left.filter((x) => entryOf.get(x) === null).slice(0, unseen)) covered.add(r);
  }
  const all: SeatView[] = rows.filter((r) => !covered.has(r)).map((r) => ({ entry: entryOf.get(r) ?? null, name: r.name, secs: r.score, me: !!r.me, gift: null, today: null, moved: false }));
  // 结算里有、座位榜上却没有的（榜被清过）：照结算的座位补上
  const onBoard = new Set(all.map((s) => s.entry).filter(Boolean));
  for (const s of state?.seats ?? []) {
    if (onBoard.has(s.entry)) continue;
    all.push({ entry: s.entry, name: s.name, secs: Math.floor((s.joined - SEAT_EPOCH) / 1000), me: false, gift: null, today: null, moved: false });
  }
  all.sort((a, b) => a.secs - b.secs || (a.entry ?? '').localeCompare(b.entry ?? ''));

  // 已经结算进去的人一定在座；剩下的按先后补到人数上限
  const seats: SeatView[] = [];
  const overflow: SeatView[] = [];
  for (const s of all) if (s.entry && stateSeat.has(s.entry)) seats.push(s);
  for (const s of all) {
    if (s.entry && stateSeat.has(s.entry)) continue;
    if (seats.length < limit) seats.push(s);
    else overflow.push(s);
  }
  seats.sort((a, b) => a.secs - b.secs || (a.entry ?? '').localeCompare(b.entry ?? ''));

  let phase: Phase;
  if (state?.final) phase = 'final';
  else if (today > pendingDay) phase = 'counting';
  else if (seats.length < MIN_PLAYERS) phase = 'waiting';
  else phase = 'open';

  for (const s of seats) {
    const st = s.entry ? stateSeat.get(s.entry) : undefined;
    if (st) {
      s.gift = { ...st.gift };
      if (!s.name) s.name = st.name;
    } else if (s.entry) {
      const g = joinGift(catalog, i.table, s.entry);
      s.gift = { id: giftInstanceId(i.table, s.entry, 'join'), type: g.id, steals: 0, locked: false, gold: false };
    }
    s.moved = phase === 'open' && movedKeys.has(`${s.secs}|${s.name}`);
    if (phase === 'open' && !s.moved && s.entry && today <= FINAL_DAY) s.today = dailyGift(catalog, i.table, s.entry, today).id;
  }

  const me = seats.find((s) => s.me) ?? overflow.find((s) => s.me) ?? null;
  return {
    table: i.table,
    tz: i.tz,
    today,
    dayNo: Math.max(1, daysBetween(firstDay, phase === 'final' && state ? state.day : today) + 1),
    phase,
    limit,
    seats,
    overflow,
    me,
    movedCount: seats.filter((s) => s.moved).length,
    state,
  };
}

/** 能不能抢这一座的礼物：不是自己、知道是哪件、没被抢满锁死。（防盗锁只有买的人自己知道，结算时才生效） */
export function stealable(s: SeatView): { ok: true } | { ok: false; why: 'self' | 'unknown' | 'maxed' } {
  if (s.me) return { ok: false, why: 'self' };
  if (!s.gift || !s.entry) return { ok: false, why: 'unknown' };
  if (s.gift.locked || s.gift.steals >= MAX_STEALS) return { ok: false, why: 'maxed' };
  return { ok: true };
}

/** 付费装饰的 key（和 build-spec、结算一致） */
export const paidKey = {
  lock: (table: string, day: string, giftId: string) => `lock:${table}:${day}:${giftId}`,
  gold: (table: string, giftId: string) => `gold:${table}:${giftId}`,
  big: (table: string) => `big:${table}`,
};

/** 拆了今天那件以后手里那件（页面当场显示；夜里结算按同一算法核对） */
export function unwrapped(table: string, entry: string, day: string, catalog: readonly Gift[] = CATALOG): HeldGift {
  return { id: giftInstanceId(table, entry, day), type: dailyGift(catalog, table, entry, day).id, steals: 0, locked: false, gold: false };
}

/**
 * 这个座位的吊牌是不是金色：结算后的局面里是金色礼盒（大家都看得到），或者是我自己、这件礼物的金色礼盒我已经付过
 * （自己当场看到；桌上别人要等今晚结算后的局面）。
 */
export function seatIsGold(table: string, s: Pick<SeatView, 'me' | 'gift'>, unlocked: Record<string, unknown>): boolean {
  if (!s.gift) return false;
  return s.gift.gold || (s.me && !!unlocked[paidKey.gold(table, s.gift.id)]);
}

export type ExtraItemKind = 'lock' | 'gold' | 'big';
export interface ExtraOffer {
  kind: ExtraItemKind;
  /** 付费解锁的键（扣积分、核对都用它） */
  key: string;
  /** 已经买过 */
  done: boolean;
  /** 现在能买 */
  on: boolean;
}

/**
 * 这一刻能买哪些装饰、各自的键：按钮显示、打开确认框、点确认扣积分三处共用，免得页面上的旧按钮、旧确认框绕过限制。
 * - 平安夜那晚截止后（圣诞节起）、已出最终结果、自己没坐在桌上：什么都不卖。
 * - 防盗锁：只在出手阶段、今天还没出手时卖（锁的是今晚）。
 * - 金色礼盒：结算期间（零点后、这一晚还没结）不卖，手里那件可能马上被换掉。
 * - 大桌：已经是大桌就不列；结算期间照常卖，下一晚生效。
 */
export function extraOffers(table: string, v: Pick<TableView, 'phase' | 'today' | 'me' | 'seats' | 'state'>, moved: boolean, unlocked: Record<string, unknown>, finalDay: string): ExtraOffer[] {
  const me = v.me;
  if (v.phase === 'final' || v.today > finalDay || !me || !v.seats.includes(me) || !me.gift) return [];
  const out: ExtraOffer[] = [];
  const lock = paidKey.lock(table, v.today, me.gift.id);
  out.push({ kind: 'lock', key: lock, done: !!unlocked[lock], on: v.phase === 'open' && !moved });
  const gold = paidKey.gold(table, me.gift.id);
  out.push({ kind: 'gold', key: gold, done: me.gift.gold || !!unlocked[gold], on: v.phase !== 'counting' });
  if (!v.state?.big) {
    const big = paidKey.big(table);
    out.push({ kind: 'big', key: big, done: !!unlocked[big], on: true });
  }
  return out;
}
