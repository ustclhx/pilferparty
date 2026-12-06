import { AWARD_NAMES } from './awards.ts';
/**
 * 早报的文字：把结算结果里的事件（log）和链（chains）写成一句句话。纯函数。
 * 句子都是预设的，只往里填玩家名和礼物名（礼物名来自 game/gifts.json）。
 */
import { CATALOG, type GameEvent, type Gift, type StealChain, type TableState } from '../game/index.ts';

export type Stamp = 'STOLEN' | 'UNWRAPPED' | 'SO CLOSE' | 'BLOCKED' | 'LOCKED' | 'NEW' | 'FULL';

export interface Line {
  /** 卡片左边的礼物（清单 id） */
  gift: string | null;
  text: string;
  small?: string;
  /** 没抢到的安慰话 */
  quip?: string;
  stamp: Stamp;
}

export interface Names {
  name: (entry: string) => string;
  gift: (type: string | null | undefined) => string;
}

export function namer(state: Pick<TableState, 'seats'> | null, extra: Record<string, string> = {}, catalog: readonly Gift[] = CATALOG): Names {
  const byEntry = new Map<string, string>(Object.entries(extra));
  for (const s of state?.seats ?? []) if (s.name) byEntry.set(s.entry, s.name);
  const byGift = new Map(catalog.map((g) => [g.id, g.name]));
  return {
    name: (e) => byEntry.get(e) || 'Someone',
    gift: (t) => (t && byGift.get(t)) || 'a mystery gift',
  };
}

/** 没抢到时的安慰话（按原因各一组，按事件挑一句，同一份结果每次挑到同一句） */
export const QUIPS: Record<'outbid' | 'anti_theft' | 'other', readonly string[]> = {
  outbid: ['Fair and square. Mostly square.', 'Tomorrow is another heist.', 'The gift was flattered, though.', 'Practice run. Obviously.'],
  anti_theft: ['Foiled by a padlock.', 'Some gifts come with security.', 'Rattled the lock, got nothing.'],
  other: ['The gift had already left the building.', 'Grabbed at thin air.'],
};

const pick = <T>(list: readonly T[], seed: string): T => {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return list[h % list.length]!;
};

function why(e: Extract<GameEvent, { kind: 'steal_failed' }>, n: Names): string {
  switch (e.reason) {
    case 'outbid': {
      const w = n.name(e.winner ?? '');
      if (e.why === 'fewer_steals') return `${w} had fewer steals`;
      if (e.why === 'earlier') return `${w} moved first`;
      return `${w} won the tiebreak`;
    }
    case 'anti_theft':
      return `${n.name(e.holder ?? '')} had it locked`;
    case 'maxed':
      return 'It was already locked for good';
    case 'own':
      return 'It was already yours';
    default:
      return 'It had already left the table';
  }
}

/** 早报里的事件卡片（不含入座之外的作废记录；被防盗锁挡下的按每个抢的人各一张） */
export function reportLines(state: Pick<TableState, 'log' | 'seats'>, n: Names): Line[] {
  const out: Line[] = [];
  const opened = new Set(state.log.flatMap((e) => (e.kind === 'open' ? [e.entry] : [])));
  const joins: Extract<GameEvent, { kind: 'join' }>[] = [];
  for (const e of state.log) {
    switch (e.kind) {
      case 'join':
        joins.push(e);
        break;
      case 'open':
        out.push({ gift: e.giftType, text: `${n.name(e.entry)} unwrapped ${n.gift(e.giftType)}`, stamp: 'UNWRAPPED' });
        break;
      case 'steal': {
        let small: string;
        if (e.receivedType) small = `${n.name(e.victim)} got ${n.gift(e.receivedType)}`;
        else if (opened.has(e.victim)) small = `${n.name(e.victim)} unwrapped a new gift`;
        else small = `${n.name(e.victim)} stole another gift`;
        out.push({ gift: e.giftType, text: `${n.name(e.thief)} stole ${n.gift(e.giftType)}`, small, stamp: 'STOLEN' });
        break;
      }
      case 'steal_failed': {
        const blocked = e.reason === 'anti_theft';
        const group = e.reason === 'outbid' ? 'outbid' : blocked ? 'anti_theft' : 'other';
        out.push({
          gift: e.giftType,
          text: `${n.name(e.thief)} went for ${n.gift(e.giftType)}`,
          small: why(e, n),
          quip: pick(QUIPS[group], `${e.thief}|${e.gift}`),
          stamp: blocked ? 'BLOCKED' : e.reason === 'maxed' ? 'LOCKED' : 'SO CLOSE',
        });
        break;
      }
      case 'maxed':
        out.push({ gift: e.giftType, text: `${n.gift(e.giftType)} is locked for good`, small: `${n.name(e.holder)} keeps it`, stamp: 'LOCKED' });
        break;
      case 'seat_full':
        out.push({ gift: null, text: `${n.name(e.entry)} couldn’t get a seat`, small: `The table is full at ${e.limit}`, stamp: 'FULL' });
        break;
      default:
        break;
    }
  }
  // 入座的合成一条
  if (joins.length === 1) out.push({ gift: joins[0]!.giftType, text: `${n.name(joins[0]!.entry)} took a seat`, small: `Started with ${n.gift(joins[0]!.giftType)}`, stamp: 'NEW' });
  else if (joins.length > 1) {
    const names = joins.map((j) => n.name(j.entry));
    out.push({ gift: null, text: `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} took seats`, stamp: 'NEW' });
  }
  // 先放抢到的和挡下的，再放拆的、没抢到的，最后是入座
  const order: Stamp[] = ['STOLEN', 'BLOCKED', 'LOCKED', 'SO CLOSE', 'UNWRAPPED', 'NEW', 'FULL'];
  return out.sort((a, b) => order.indexOf(a.stamp) - order.indexOf(b.stamp));
}

/** 画成一行箭头的：三个人以上的连环（链或圈）。两个人的抢和互换在事件卡片里已经写清了 */
export const drawnChains = (chains: readonly StealChain[] | undefined): StealChain[] => (chains ?? []).filter((c) => c.players.length >= 3);

/** 一条链的说明：箭头表示「抢了」 */
export function chainCaption(c: StealChain, n: Names): string {
  if (c.kind === 'cycle') return `Full circle: all ${c.players.length} people got the gift they went for.`;
  const first = n.name(c.players[0]!);
  const last = n.name(c.players[c.players.length - 1]!);
  if (c.tailOpened) return `All steals went through. ${last} unwrapped a new gift, so ${first}’s old one was tossed.`;
  return `All steals went through. ${last} got ${first}’s old gift: ${n.gift(c.headGift?.type)}.`;
}

/** 链框上面的小标题和箭头说明 */
export const chainLabel = (c: StealChain): string => (c.kind === 'cycle' ? 'Steal circle' : 'Chain of steals');
export const ARROW_LEGEND = '→ means “stole from”';

/**
 * 退款说明：只给本人看（不进全桌的事件卡片和竖图）。结算结果 log 里 kind:'refund' 的事件，entry 是本人才显示。
 * gift 是礼物实例号，礼物名从这份结果里找（座位手里的、事件里的），找不到写 your gift。
 */
export function refundLines(state: Pick<TableState, 'log' | 'seats'>, me: string, n: Names, day: (d: string) => string): string[] {
  const typeOf = (id: string): string | null => {
    const s = state.seats.find((x) => x.gift.id === id);
    if (s) return s.gift.type;
    for (const e of state.log) if ('gift' in e && e.gift === id && 'giftType' in e && e.giftType) return e.giftType;
    return null;
  };
  return state.log.flatMap((e) => {
    if (e.kind !== 'refund' || e.entry !== me) return [];
    const t = typeOf(e.gift);
    return [`Sorry, your anti-theft lock on ${t ? n.gift(t) : 'your gift'} for ${day(e.day)} didn’t work because of a bug on our end. We’ve already returned your ${e.credits} credits.`];
  });
}

/** 给看早报的这个人自己的一句（链尾、链中间、链头、圈、拆、没抢到、被抢） */
export function personalLine(state: Pick<TableState, 'log' | 'chains'>, me: string, n: Names): string | null {
  for (const c of state.chains ?? []) {
    const i = c.players.indexOf(me);
    if (i < 0) continue;
    const last = c.players.length - 1;
    if (c.kind === 'cycle') {
      const next = c.players[(i + 1) % c.players.length]!;
      const prev = c.players[(i - 1 + c.players.length) % c.players.length]!;
      return `You got ${n.name(next)}’s ${n.gift(c.taken[i]?.type)}. The same night ${n.name(prev)} took your ${n.gift(c.taken[(i - 1 + c.players.length) % c.players.length]?.type)}.`;
    }
    if (i === 0) return `You stole ${n.name(c.players[1]!)}’s ${n.gift(c.taken[0]?.type)}.`;
    if (i < last) {
      return `You got ${n.name(c.players[i + 1]!)}’s ${n.gift(c.taken[i]?.type)}. The same night ${n.name(c.players[i - 1]!)} took your old ${n.gift(c.taken[i - 1]?.type)}.`;
    }
    // 链尾：被抢了，自己没抢成
    const thief = c.players[i - 1]!;
    const mine = n.gift(c.taken[i - 1]?.type);
    if (c.tailOpened) return `${n.name(thief)} stole your ${mine}. You unwrapped a new one, so you keep that.`;
    if (i === 1) return `${n.name(thief)} stole your ${mine}. You got their ${n.gift(c.headGift?.type)}.`;
    const thiefOfThief = c.players[i - 2]!;
    const head = c.players[0]!;
    return `${n.name(thief)} stole your ${mine}. ${n.name(thiefOfThief)} took ${n.name(thief)}’s own gift the same night, so you got ${head === thiefOfThief ? 'what ' + n.name(head) + ' left behind' : n.name(head) + '’s'}: ${n.gift(c.headGift?.type)}.`;
  }
  for (const e of state.log) {
    if (e.kind === 'open' && e.entry === me) return `You unwrapped ${n.gift(e.giftType)}.`;
    if (e.kind === 'steal_failed' && e.thief === me) {
      if (e.reason === 'outbid') {
        const w = n.name(e.winner ?? '');
        const r = e.why === 'fewer_steals' ? `${w} had fewer steals` : e.why === 'earlier' ? `${w} moved first` : `${w} won the tiebreak`;
        return `You went for ${n.gift(e.giftType)} but ${r}. You keep your gift.`;
      }
      if (e.reason === 'anti_theft') return `You went for ${n.gift(e.giftType)}, but it was locked. You keep your gift.`;
      return `You went for ${n.gift(e.giftType)} but it couldn’t be taken. You keep your gift.`;
    }
  }
  return null;
}

/** 平安夜的一项奖：最多列两个人（再多写 +N more），每人带他最后手里那件；左边图标 = 第一个获奖者手里那件 */
export interface AwardView {
  title: string;
  /** 一行：人名（最多两个，再多「+N more」） */
  names: string;
  /** 第二行：次数，或「人名: 礼物名」 */
  detail: string;
  gift: string | null;
}

export const AWARD_MAX_NAMES = 2;

/** 最终奖项（平安夜）：三项 */
export function awardLines(state: TableState, n: Names): AwardView[] {
  const a = state.awards;
  if (!a) return [];
  const giftOf = (e: string | undefined) => state.seats.find((s) => s.entry === e)?.gift.type ?? null;
  const shown = (es: string[]) => es.slice(0, AWARD_MAX_NAMES);
  const more = (es: string[]) => (es.length > AWARD_MAX_NAMES ? ` +${es.length - AWARD_MAX_NAMES} more` : '');
  const names = (es: string[]) => (es.length ? shown(es).map(n.name).join(', ') + more(es) : 'Nobody');
  const times = (v: number, one: string, many: string) => (v ? `${v} ${v === 1 ? one : many}` : '');
  const w = a.worstGift.entries;
  return [
    { title: AWARD_NAMES.topThief, names: names(a.topThief.entries), detail: times(a.topThief.value, 'steal', 'steals'), gift: giftOf(a.topThief.entries[0]) },
    { title: AWARD_NAMES.mostRobbed, names: names(a.mostRobbed.entries), detail: a.mostRobbed.value ? `Robbed ${a.mostRobbed.value === 1 ? 'once' : `${a.mostRobbed.value} times`}` : '', gift: giftOf(a.mostRobbed.entries[0]) },
    {
      title: AWARD_NAMES.worstGift,
      names: names(w),
      detail: shown(w).map((e) => (w.length > 1 ? `${n.name(e)}: ${n.gift(giftOf(e))}` : n.gift(giftOf(e)))).join(' · '),
      gift: giftOf(w[0]),
    },
  ];
}
