/**
 * 每晚结算（纯函数：不碰网络、不读时钟，同样的输入一定算出同样的结果）。规则见 README「结算规则」。
 *
 * 一晚的计算顺序：
 *  1. 座位：上次的座位 + 排行榜上在 cutoff 之前入座的新人，按入座先后坐到人数上限（game/limits.ts，大桌更多）为止，
 *     多出来的不算入座、记一条 seat_full；新人当场拿入座礼物（一人始终恰好一件）。
 *  2. 行动：只认 d = 这一天、cutoff 之前、已入座的人交的；每人只认最早一条（时间相同按记录 id）。
 *  3. 抢：都按结算前的局面判断（不连锁）。目标不在别人手里 → gone / 抢自己的 → own / 已被抢满 3 次 → maxed /
 *     这一天有防盗锁 → anti_theft（当晚行动作废，早报点名）。同一件几个人抢：这一晚之前抢到次数少的得手，
 *     一样多先交的得手，再一样按玩家编号。一件一晚只有一个人得手，所以只算被抢 1 次。
 *  4. 落位：抢到的人拿那件；拆的人拿今天自己那件（旧的作废，被别人抢走了就归抢的人）；被抢的人换回抢的人原来那件——
 *     那件当晚也被第三个人抢走时，换回抢的人本该换回的那件（沿着抢的链往下找，链一定在某件没被抢走的礼物处停下）；
 *     被抢的人当晚自己拆了新的，换回的那件作废。没出手的、没抢到的都保留手里那件。
 *  5. 平安夜（finalDay）那次 final = true、出最终奖项；final 之后再结算原样返回。
 * 付费：防盗锁按第 3 步生效；金色礼盒、大桌只改外观（gold / big 标记），不影响谁得手。
 */
import { tierRank } from './catalog.ts';
import { addDays } from './dates.ts';
import { seatLimit } from './limits.ts';
import { dailyGift, giftInstanceId, joinGift } from './draw.ts';
import type { ActionRecord, Award, Awards, GameEvent, Gift, GiftRef, HeldGift, SeatState, SettleInput, StealChain, TableState } from './types.ts';

export const FINAL_DAY = '20261224';
export const MAX_STEALS = 3;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function settle(input: SettleInput): TableState {
  const { table, day, cutoff, catalog } = input;
  const finalDay = input.finalDay ?? FINAL_DAY;
  const prev = input.prev ? clone(input.prev) : null;
  if (prev?.final) return prev;
  if (prev && prev.table !== table.id) throw new Error(`上次的结果是桌 ${prev.table} 的，不是 ${table.id}`);
  if (prev && day <= prev.day) throw new Error(`桌 ${table.id} 已经结算到 ${prev.day}，不能再结 ${day}`);
  if (day > finalDay) throw new Error(`${day} 在最终锁定日 ${finalDay} 之后`);
  if (!catalog.length) throw new Error('礼物清单是空的');

  const t = table.id;
  const byId = new Map<string, Gift>(catalog.map((g) => [g.id, g]));
  const log: GameEvent[] = [];

  // 付费解锁：只认 cutoff 之前付的
  const paid = new Set(input.paid.filter((p) => p.at < cutoff).map((p) => p.key));
  const big = (prev?.big ?? false) || paid.has(`big:${t}`);
  const isGold = (giftId: string) => paid.has(`gold:${t}:${giftId}`);
  const antiTheft = (giftId: string) => paid.has(`lock:${t}:${day}:${giftId}`);

  // 1. 座位
  const seats: SeatState[] = prev ? prev.seats : [];
  const seatOf = new Map(seats.map((s) => [s.entry, s]));
  const boardSeats = input.seats
    .filter((s) => s.joined < cutoff && typeof s.entry === 'string' && s.entry.length > 0)
    .slice()
    .sort((a, b) => a.joined - b.joined || cmp(a.entry, b.entry));
  const limit = seatLimit(big);
  const turnedAway = new Set(prev?.turnedAway ?? []);
  for (const b of boardSeats) {
    const have = seatOf.get(b.entry);
    if (have) {
      if (b.name) have.name = b.name;
      continue;
    }
    if (seats.length >= limit) {
      // 排行榜上入座晚的、超出人数上限的：不算入座，行动也不认
      if (!turnedAway.has(b.entry)) log.push({ kind: 'seat_full', entry: b.entry, limit });
      turnedAway.add(b.entry);
      continue;
    }
    turnedAway.delete(b.entry);
    const g = joinGift(catalog, t, b.entry);
    const seat: SeatState = {
      entry: b.entry,
      name: b.name,
      joined: b.joined,
      gift: { id: giftInstanceId(t, b.entry, 'join'), type: g.id, steals: 0, locked: false, gold: false },
      todayGift: '',
      stole: 0,
      robbed: 0,
    };
    seats.push(seat);
    seatOf.set(b.entry, seat);
    log.push({ kind: 'join', entry: b.entry, gift: seat.gift.id, giftType: g.id });
  }
  for (const s of seats) s.gift.gold = s.gift.gold || isGold(s.gift.id);

  // 结算前的局面：每件礼物在谁手里
  const holderOf = new Map(seats.map((s) => [s.gift.id, s.entry]));
  const pre = new Map(seats.map((s) => [s.entry, s.gift]));
  const stoleBefore = new Map(seats.map((s) => [s.entry, s.stole]));

  // 2. 行动：每人只认最早一条
  const first = new Map<string, ActionRecord>();
  const valid = input.actions
    .filter((a) => a && a.d === day && a.at < cutoff && seatOf.has(a.creator) && (a.a === 'open' || (a.a === 'steal' && typeof a.g === 'string')))
    .slice()
    .sort((x, y) => x.at - y.at || cmp(x.id, y.id));
  for (const a of valid) if (!first.has(a.creator)) first.set(a.creator, a);

  // 3. 抢
  const giftType = (giftId: string) => {
    const e = holderOf.get(giftId);
    return e ? pre.get(e)!.type : null;
  };
  const contenders = new Map<string, ActionRecord[]>();
  const blocked = new Map<string, string[]>();
  for (const s of seats) {
    const a = first.get(s.entry);
    if (!a || a.a !== 'steal') continue;
    const g = a.g!;
    const holder = holderOf.get(g) ?? null;
    const fail = (reason: 'gone' | 'own' | 'maxed' | 'anti_theft') =>
      log.push({ kind: 'steal_failed', thief: s.entry, gift: g, giftType: giftType(g), holder, reason });
    if (!holder) fail('gone');
    else if (holder === s.entry) fail('own');
    else if (pre.get(holder)!.locked) fail('maxed');
    else if (antiTheft(g)) {
      fail('anti_theft');
      blocked.set(g, [...(blocked.get(g) ?? []), s.entry]);
    } else contenders.set(g, [...(contenders.get(g) ?? []), a]);
  }
  for (const [g, thieves] of [...blocked].sort((x, y) => cmp(x[0], y[0]))) {
    log.push({ kind: 'lock_blocked', gift: g, giftType: giftType(g)!, holder: holderOf.get(g)!, thieves });
  }

  /** 得手：被抢的礼物 → 抢的人 */
  const winnerOf = new Map<string, string>();
  /** 抢的人 → 抢到的礼物 */
  const won = new Map<string, string>();
  for (const [g, list] of [...contenders].sort((x, y) => cmp(x[0], y[0]))) {
    const ranked = list.slice().sort((x, y) => stoleBefore.get(x.creator)! - stoleBefore.get(y.creator)! || x.at - y.at || cmp(x.creator, y.creator) || cmp(x.id, y.id));
    const w = ranked[0]!;
    winnerOf.set(g, w.creator);
    won.set(w.creator, g);
    const ws = stoleBefore.get(w.creator)!;
    for (const l of ranked.slice(1)) {
      const ls = stoleBefore.get(l.creator)!;
      log.push({
        kind: 'steal_failed',
        thief: l.creator,
        gift: g,
        giftType: giftType(g),
        holder: holderOf.get(g)!,
        reason: 'outbid',
        winner: w.creator,
        why: ws < ls ? 'fewer_steals' : w.at < l.at ? 'earlier' : 'tiebreak',
        thiefSteals: ls,
        winnerSteals: ws,
      });
    }
  }

  // 4. 落位
  const opens = (e: string) => first.get(e)?.a === 'open';
  /** 抢的人 S 换给被抢的人的那件：S 原来那件；那件也被别人 W 抢走了，就是 W 该换给 S 的那件（S 已经不需要了，顺下去） */
  const handOff = (thief: string): HeldGift => {
    let s = thief;
    for (let guard = 0; guard <= seats.length; guard++) {
      const g = pre.get(s)!;
      const w = winnerOf.get(g.id);
      if (!w) return g;
      s = w;
    }
    throw new Error('抢的链成了环（不该发生）');
  };
  const next = new Map<string, HeldGift>();
  const discarded: { gift: HeldGift; from: string }[] = [];
  for (const s of seats) {
    const e = s.entry;
    const g = won.get(e);
    if (g) {
      const victim = holderOf.get(g)!;
      const gift = { ...pre.get(victim)! };
      gift.steals += 1;
      const justMaxed = !gift.locked && gift.steals >= MAX_STEALS;
      gift.locked = gift.locked || justMaxed;
      next.set(e, gift);
      s.stole += 1;
      seatOf.get(victim)!.robbed += 1;
      // 被抢的人自己也抢到了别的：拿他抢到的那件，不用换回（换出的那件顺着链给别人）
      const victimWon = won.has(victim);
      const victimOpens = !victimWon && opens(victim);
      const back = victimWon ? null : handOff(e);
      if (victimOpens && back) discarded.push({ gift: back, from: victim });
      const received = victimWon || victimOpens ? null : back;
      log.push({
        kind: 'steal',
        thief: e,
        victim,
        gift: g,
        giftType: gift.type,
        received: received ? received.id : null,
        receivedType: received ? received.type : null,
        steals: gift.steals,
      });
      if (justMaxed) log.push({ kind: 'maxed', gift: g, giftType: gift.type, holder: e });
    } else if (opens(e)) {
      const nd = dailyGift(catalog, t, e, day);
      const id = giftInstanceId(t, e, day);
      next.set(e, { id, type: nd.id, steals: 0, locked: false, gold: isGold(id) });
      const old = pre.get(e)!;
      log.push({ kind: 'open', entry: e, gift: id, giftType: nd.id, replaced: winnerOf.has(old.id) ? null : old.id });
    } else if (winnerOf.has(pre.get(e)!.id)) {
      next.set(e, { ...handOff(winnerOf.get(pre.get(e)!.id)!) });
    } else {
      next.set(e, pre.get(e)!);
    }
  }
  for (const d of discarded) log.push({ kind: 'discarded', gift: d.gift.id, giftType: d.gift.type, from: d.from });
  const chains = stealChains(pre, won, winnerOf, holderOf, opens);
  for (const n of input.notes ?? []) log.push(clone(n));

  const final = day === finalDay;
  const tomorrow = addDays(day, 1);
  for (const s of seats) {
    s.gift = next.get(s.entry)!;
    s.todayGift = final ? '' : dailyGift(catalog, t, s.entry, tomorrow).id;
  }

  return { table: t, day, final, big, seats, log, chains, turnedAway: [...turnedAway].sort(), awards: final ? awards(seats, byId) : null };
}

/** 把当晚成功的抢整理成链和圈（见 StealChain） */
function stealChains(
  pre: Map<string, HeldGift>,
  won: Map<string, string>,
  winnerOf: Map<string, string>,
  holderOf: Map<string, string>,
  opens: (e: string) => boolean
): StealChain[] {
  const ref = (g: HeldGift): GiftRef => ({ id: g.id, type: g.type });
  const victimOf = (thief: string) => holderOf.get(won.get(thief)!)!;
  const seen = new Set<string>();
  const out: StealChain[] = [];
  // 链头：抢成了、自己原来那件没被抢
  const heads = [...won.keys()].filter((e) => !winnerOf.has(pre.get(e)!.id)).sort(cmp);
  for (const head of heads) {
    const players = [head];
    const taken: GiftRef[] = [];
    let cur = head;
    while (won.has(cur)) {
      seen.add(cur);
      const v = victimOf(cur);
      taken.push(ref(pre.get(v)!));
      players.push(v);
      cur = v;
    }
    out.push({ kind: 'chain', players, taken, headGift: ref(pre.get(head)!), tailOpened: opens(cur) });
  }
  // 剩下抢成了的人都在圈里
  for (const start of [...won.keys()].filter((e) => !seen.has(e)).sort(cmp)) {
    if (seen.has(start)) continue;
    const players: string[] = [];
    const taken: GiftRef[] = [];
    let cur = start;
    do {
      seen.add(cur);
      players.push(cur);
      const v = victimOf(cur);
      taken.push(ref(pre.get(v)!));
      cur = v;
    } while (cur !== start);
    out.push({ kind: 'cycle', players, taken, headGift: null, tailOpened: false });
  }
  return out.sort((a, b) => b.players.length - a.players.length || cmp(a.players[0]!, b.players[0]!));
}

function top(seats: SeatState[], f: (s: SeatState) => number): Award {
  const value = Math.max(0, ...seats.map(f));
  return { entries: value > 0 ? seats.filter((s) => f(s) === value).map((s) => s.entry) : [], value };
}

/** 最终奖项：头号大盗、被抢最惨、抱着最差礼物（并列的都列上） */
export function awards(seats: SeatState[], byId: Map<string, Gift>): Awards {
  const ranked = seats.map((s) => ({ s, g: byId.get(s.gift.type) })).filter((x) => x.g);
  const worst = ranked.length ? Math.min(...ranked.map((x) => tierRank(x.g!.tier))) : -1;
  const losers = ranked.filter((x) => tierRank(x.g!.tier) === worst);
  return {
    topThief: top(seats, (s) => s.stole),
    mostRobbed: top(seats, (s) => s.robbed),
    worstGift: {
      entries: losers.map((x) => x.s.entry),
      value: worst,
      tier: losers[0]?.g!.tier ?? null,
      giftTypes: [...new Set(losers.map((x) => x.g!.id))],
    },
  };
}
