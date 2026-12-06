import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATALOG } from '../game/catalog.ts';
import { addDays, dayEnd } from '../game/dates.ts';
import { dailyGift, giftInstanceId, joinGift } from '../game/draw.ts';
import { settle } from '../game/settle.ts';
import type { ActionRecord, GameEvent, Gift, PaidUnlock, SeatEntry, SettleInput, TableState } from '../game/types.ts';

const T = 'abcdefghjk';
const TZ = 'America/New_York';
const D0 = '20261205';
const start = (day: string) => dayEnd(TZ, addDays(day, -1));
const cutoffOf = (day: string) => dayEnd(TZ, day);

const seat = (entry: string, joinedOffset = 0): SeatEntry => ({ entry, name: entry.toUpperCase(), joined: start(D0) + 1000 + joinedOffset });
const joinId = (e: string) => giftInstanceId(T, e, 'join');
const dayId = (e: string, d: string) => giftInstanceId(T, e, d);

let seq = 0;
function act(creator: string, a: 'open' | 'steal', g?: string, opts: { at?: number; d?: string } = {}): ActionRecord {
  const d = opts.d ?? D0;
  seq++;
  return { id: `r${String(seq).padStart(9, '0')}`, creator, at: opts.at ?? start(d) + 60_000 + seq, d, a, ...(g ? { g } : {}) };
}

function input(day: string, prev: TableState | null, seats: SeatEntry[], actions: ActionRecord[] = [], paid: PaidUnlock[] = [], catalog: readonly Gift[] = CATALOG): SettleInput {
  return { table: { id: T, tz: TZ }, day, cutoff: cutoffOf(day), prev, seats, actions, paid, catalog };
}

const holding = (s: TableState) => Object.fromEntries(s.seats.map((x) => [x.entry, x.gift.id]));
const events = <K extends GameEvent['kind']>(s: TableState, kind: K) => s.log.filter((e): e is Extract<GameEvent, { kind: K }> => e.kind === kind);
const seatOf = (s: TableState, e: string) => s.seats.find((x) => x.entry === e)!;

/** 先结一天让大家入座，返回入座后的局面 */
function seated(entries: string[], day = D0): TableState {
  return settle(input(day, null, entries.map((e) => seat(e))));
}
const day1 = addDays(D0, 1);
const at1 = (n: number) => start(day1) + n * 1000;

function assertOneGiftEach(s: TableState) {
  const ids = s.seats.map((x) => x.gift.id);
  assert.equal(new Set(ids).size, ids.length, 'no gift held twice');
  for (const x of s.seats) assert.ok(x.gift && x.gift.id && x.gift.type, 'everyone holds exactly one gift');
}

test('joining gives the seeded join gift immediately, logged as join', () => {
  const s = seated(['aaaaaaaa', 'bbbbbbbb']);
  assert.equal(s.table, T);
  assert.equal(s.day, D0);
  assert.equal(s.final, false);
  assert.equal(seatOf(s, 'aaaaaaaa').gift.id, joinId('aaaaaaaa'));
  assert.equal(seatOf(s, 'aaaaaaaa').gift.type, joinGift(CATALOG, T, 'aaaaaaaa').id);
  assert.deepEqual(seatOf(s, 'aaaaaaaa').gift, { id: joinId('aaaaaaaa'), type: joinGift(CATALOG, T, 'aaaaaaaa').id, steals: 0, locked: false, gold: false });
  assert.equal(events(s, 'join').length, 2);
  // todayGift = 下一天的未拆礼物
  assert.equal(seatOf(s, 'bbbbbbbb').todayGift, dailyGift(CATALOG, T, 'bbbbbbbb', day1).id);
});

test('seats that joined after the cutoff wait for the next settlement; seat order is by join time', () => {
  const late: SeatEntry = { entry: 'cccccccc', name: 'C', joined: cutoffOf(D0) + 5 };
  const s = settle(input(D0, null, [seat('bbbbbbbb', 10), seat('aaaaaaaa', 0), late]));
  assert.deepEqual(s.seats.map((x) => x.entry), ['aaaaaaaa', 'bbbbbbbb']);
  const s2 = settle(input(day1, s, [seat('aaaaaaaa'), seat('bbbbbbbb'), late]));
  assert.deepEqual(s2.seats.map((x) => x.entry), ['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  assert.deepEqual(events(s2, 'join').map((e) => e.entry), ['cccccccc']);
});

test('open replaces the held gift with today\'s gift; the old one is void', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const s1 = settle(input(day1, s0, [seat('aaaaaaaa'), seat('bbbbbbbb')], [act('aaaaaaaa', 'open', undefined, { d: day1, at: at1(1) })]));
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.id, dayId('aaaaaaaa', day1));
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.type, dailyGift(CATALOG, T, 'aaaaaaaa', day1).id);
  assert.deepEqual(events(s1, 'open'), [{ kind: 'open', entry: 'aaaaaaaa', gift: dayId('aaaaaaaa', day1), giftType: dailyGift(CATALOG, T, 'aaaaaaaa', day1).id, replaced: joinId('aaaaaaaa') }]);
  // 旧礼物不回到桌上：没人拿着它
  assert.ok(!s1.seats.some((x) => x.gift.id === joinId('aaaaaaaa')));
  assertOneGiftEach(s1);
});

test('no action = keep your gift, no penalty, no auto-open', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const s1 = settle(input(day1, s0, [seat('aaaaaaaa'), seat('bbbbbbbb')], []));
  assert.deepEqual(holding(s1), holding(s0));
  assert.deepEqual(s1.log, []);
});

test('steal = swap: thief takes the gift, victim gets the thief\'s gift; counts update', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const s1 = settle(input(day1, s0, [], [act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) })]));
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.id, joinId('bbbbbbbb'));
  assert.equal(seatOf(s1, 'bbbbbbbb').gift.id, joinId('aaaaaaaa'));
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.steals, 1);
  assert.equal(seatOf(s1, 'bbbbbbbb').gift.steals, 0);
  assert.equal(seatOf(s1, 'aaaaaaaa').stole, 1);
  assert.equal(seatOf(s1, 'bbbbbbbb').robbed, 1);
  const [ev] = events(s1, 'steal');
  assert.deepEqual(ev, { kind: 'steal', thief: 'aaaaaaaa', victim: 'bbbbbbbb', gift: joinId('bbbbbbbb'), giftType: joinGift(CATALOG, T, 'bbbbbbbb').id, received: joinId('aaaaaaaa'), receivedType: joinGift(CATALOG, T, 'aaaaaaaa').id, steals: 1 });
  assertOneGiftEach(s1);
});

test('conflict: the player with fewer successful steals before tonight wins, even if later', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd']);
  // 第一晚：a 抢 d 成功，a 有 1 次
  const s1 = settle(input(day1, s0, [], [act('aaaaaaaa', 'steal', joinId('dddddddd'), { d: day1, at: at1(1) })]));
  const day2 = addDays(day1, 1);
  const s2 = settle(
    input(day2, s1, [], [
      act('aaaaaaaa', 'steal', joinId('cccccccc'), { d: day2, at: start(day2) + 1000 }),
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day2, at: start(day2) + 9000 }),
    ])
  );
  assert.equal(seatOf(s2, 'bbbbbbbb').gift.id, joinId('cccccccc'));
  assert.equal(seatOf(s2, 'cccccccc').gift.id, joinId('bbbbbbbb'));
  // 输的人保留手里那件
  assert.equal(seatOf(s2, 'aaaaaaaa').gift.id, joinId('dddddddd'));
  const [f] = events(s2, 'steal_failed');
  assert.equal(f!.thief, 'aaaaaaaa');
  assert.equal(f!.reason, 'outbid');
  assert.equal(f!.winner, 'bbbbbbbb');
  assert.equal(f!.why, 'fewer_steals');
  assert.equal(f!.thiefSteals, 1);
  assert.equal(f!.winnerSteals, 0);
  assertOneGiftEach(s2);
});

test('conflict tie on steal count: the earlier submission wins', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const s1 = settle(
    input(day1, s0, [], [
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(5) }),
      act('aaaaaaaa', 'steal', joinId('cccccccc'), { d: day1, at: at1(2) }),
    ])
  );
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.id, joinId('cccccccc'));
  assert.equal(seatOf(s1, 'bbbbbbbb').gift.id, joinId('bbbbbbbb'));
  const [f] = events(s1, 'steal_failed');
  assert.deepEqual([f!.thief, f!.winner, f!.why], ['bbbbbbbb', 'aaaaaaaa', 'earlier']);
});

test('a gift stolen by several players in one night counts as stolen once', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd']);
  const s1 = settle(
    input(day1, s0, [], [
      act('aaaaaaaa', 'steal', joinId('dddddddd'), { d: day1, at: at1(1) }),
      act('bbbbbbbb', 'steal', joinId('dddddddd'), { d: day1, at: at1(2) }),
      act('cccccccc', 'steal', joinId('dddddddd'), { d: day1, at: at1(3) }),
    ])
  );
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.steals, 1);
  assert.equal(seatOf(s1, 'dddddddd').robbed, 1);
  assert.equal(events(s1, 'steal_failed').length, 2);
});

test('no chaining: A steals B, B steals C — each against the pre-settlement state; C gets A\'s old gift', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const s1 = settle(
    input(day1, s0, [], [
      act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) }),
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(2) }),
    ])
  );
  assert.deepEqual(holding(s1), { aaaaaaaa: joinId('bbbbbbbb'), bbbbbbbb: joinId('cccccccc'), cccccccc: joinId('aaaaaaaa') });
  const steals = events(s1, 'steal');
  assert.equal(steals.find((e) => e.thief === 'aaaaaaaa')!.received, null, 'B took something himself, nothing handed to him');
  assert.equal(steals.find((e) => e.thief === 'bbbbbbbb')!.received, joinId('aaaaaaaa'));
  assert.equal(seatOf(s1, 'aaaaaaaa').stole + seatOf(s1, 'bbbbbbbb').stole, 2);
  assertOneGiftEach(s1);
});

test('mutual steal and three-way cycle resolve without loops', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const mutual = settle(
    input(day1, s0, [], [act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) }), act('bbbbbbbb', 'steal', joinId('aaaaaaaa'), { d: day1, at: at1(2) })])
  );
  assert.deepEqual(holding(mutual), { aaaaaaaa: joinId('bbbbbbbb'), bbbbbbbb: joinId('aaaaaaaa'), cccccccc: joinId('cccccccc') });
  const cycle = settle(
    input(day1, s0, [], [
      act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) }),
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(2) }),
      act('cccccccc', 'steal', joinId('aaaaaaaa'), { d: day1, at: at1(3) }),
    ])
  );
  assert.deepEqual(holding(cycle), { aaaaaaaa: joinId('bbbbbbbb'), bbbbbbbb: joinId('cccccccc'), cccccccc: joinId('aaaaaaaa') });
  assertOneGiftEach(cycle);
});

test('edge 1: you open while someone steals your old gift — thief takes the old one, you keep the new one, thief\'s old gift is void', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const s1 = settle(
    input(day1, s0, [], [act('aaaaaaaa', 'open', undefined, { d: day1, at: at1(1) }), act('bbbbbbbb', 'steal', joinId('aaaaaaaa'), { d: day1, at: at1(2) })])
  );
  assert.deepEqual(holding(s1), { aaaaaaaa: dayId('aaaaaaaa', day1), bbbbbbbb: joinId('aaaaaaaa') });
  assert.equal(events(s1, 'open')[0]!.replaced, null, 'old gift went to the thief, not void');
  assert.equal(events(s1, 'steal')[0]!.received, null);
  assert.deepEqual(events(s1, 'discarded'), [{ kind: 'discarded', gift: joinId('bbbbbbbb'), giftType: joinGift(CATALOG, T, 'bbbbbbbb').id, from: 'aaaaaaaa' }]);
  assert.equal(seatOf(s1, 'aaaaaaaa').robbed, 1);
  assertOneGiftEach(s1);
});

test('3-steal lock: the third steal locks the gift; later attempts fail as maxed', () => {
  let s = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd']);
  const g = joinId('dddddddd');
  const thieves = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'];
  let day = D0;
  for (const th of thieves) {
    day = addDays(day, 1);
    s = settle(input(day, s, [], [act(th, 'steal', g, { d: day, at: start(day) + 1000 })]));
  }
  const holder = s.seats.find((x) => x.gift.id === g)!;
  assert.equal(holder.entry, 'cccccccc');
  assert.equal(holder.gift.steals, 3);
  assert.equal(holder.gift.locked, true);
  assert.deepEqual(events(s, 'maxed'), [{ kind: 'maxed', gift: g, giftType: holder.gift.type, holder: 'cccccccc' }]);
  day = addDays(day, 1);
  const s2 = settle(input(day, s, [], [act('dddddddd', 'steal', g, { d: day, at: start(day) + 1000 })]));
  assert.equal(seatOf(s2, 'cccccccc').gift.id, g);
  assert.equal(events(s2, 'steal_failed')[0]!.reason, 'maxed');
});

test('edge 3: the owner may open to replace a maxed gift; the lock goes away with the old gift', () => {
  let s = seated(['aaaaaaaa', 'bbbbbbbb']);
  const prev = structuredClone(s);
  prev.seats[0]!.gift.steals = 3;
  prev.seats[0]!.gift.locked = true;
  const s1 = settle(input(day1, prev, [], [act('aaaaaaaa', 'open', undefined, { d: day1, at: at1(1) })]));
  assert.deepEqual(seatOf(s1, 'aaaaaaaa').gift, { id: dayId('aaaaaaaa', day1), type: dailyGift(CATALOG, T, 'aaaaaaaa', day1).id, steals: 0, locked: false, gold: false });
  s = s1;
  assert.ok(!s.seats.some((x) => x.gift.id === joinId('aaaaaaaa')));
});

test('anti-theft lock bought before settlement voids every attempt on that gift and names them', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const g = joinId('cccccccc');
  const s1 = settle(
    input(
      day1,
      s0,
      [],
      [act('aaaaaaaa', 'steal', g, { d: day1, at: at1(1) }), act('bbbbbbbb', 'steal', g, { d: day1, at: at1(2) })],
      [{ key: `lock:${T}:${day1}:${g}`, at: at1(0) }]
    )
  );
  assert.deepEqual(holding(s1), holding(s0));
  assert.deepEqual(events(s1, 'steal_failed').map((e) => [e.thief, e.reason]), [['aaaaaaaa', 'anti_theft'], ['bbbbbbbb', 'anti_theft']]);
  assert.deepEqual(events(s1, 'lock_blocked'), [{ kind: 'lock_blocked', gift: g, giftType: joinGift(CATALOG, T, 'cccccccc').id, holder: 'cccccccc', thieves: ['aaaaaaaa', 'bbbbbbbb'] }]);
  assert.equal(seatOf(s1, 'cccccccc').robbed, 0);
  assert.equal(seatOf(s1, 'cccccccc').gift.steals, 0);
});

test('anti-theft lock bought after the cutoff, or for another day, does nothing', () => {
  const s0 = seated(['aaaaaaaa', 'cccccccc']);
  const g = joinId('cccccccc');
  const acts = [act('aaaaaaaa', 'steal', g, { d: day1, at: at1(1) })];
  const late = settle(input(day1, s0, [], acts, [{ key: `lock:${T}:${day1}:${g}`, at: cutoffOf(day1) }]));
  assert.equal(seatOf(late, 'aaaaaaaa').gift.id, g);
  const otherDay = settle(input(day1, s0, [], acts, [{ key: `lock:${T}:${D0}:${g}`, at: at1(0) }]));
  assert.equal(seatOf(otherDay, 'aaaaaaaa').gift.id, g);
});

test('edge 3: an anti-theft-locked gift can still be replaced by its owner opening; steals on it that night are void', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const g = joinId('aaaaaaaa');
  const s1 = settle(
    input(day1, s0, [], [act('aaaaaaaa', 'open', undefined, { d: day1, at: at1(1) }), act('bbbbbbbb', 'steal', g, { d: day1, at: at1(2) })], [{ key: `lock:${T}:${day1}:${g}`, at: at1(0) }])
  );
  assert.deepEqual(holding(s1), { aaaaaaaa: dayId('aaaaaaaa', day1), bbbbbbbb: joinId('bbbbbbbb') });
  assert.equal(events(s1, 'open')[0]!.replaced, g);
  assert.equal(events(s1, 'steal_failed')[0]!.reason, 'anti_theft');
});

test('only the earliest action per player per day counts; other days, late and unseated actions are ignored', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const s1 = settle(
    input(day1, s0, [], [
      act('aaaaaaaa', 'steal', joinId('cccccccc'), { d: day1, at: at1(9) }),
      act('aaaaaaaa', 'open', undefined, { d: day1, at: at1(3) }),
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: D0, at: at1(1) }),
      act('bbbbbbbb', 'steal', joinId('aaaaaaaa'), { d: day1, at: cutoffOf(day1) + 1 }),
      act('zzzzzzzz', 'steal', joinId('cccccccc'), { d: day1, at: at1(1) }),
    ])
  );
  assert.deepEqual(holding(s1), { aaaaaaaa: dayId('aaaaaaaa', day1), bbbbbbbb: joinId('bbbbbbbb'), cccccccc: joinId('cccccccc') });
  assert.deepEqual(s1.log.map((e) => e.kind), ['open']);
});

test('same-millisecond duplicates are ordered by record id', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const at = at1(1);
  const s1 = settle(
    input(day1, s0, [], [
      { id: 'r2', creator: 'aaaaaaaa', at, d: day1, a: 'steal', g: joinId('bbbbbbbb') },
      { id: 'r1', creator: 'aaaaaaaa', at, d: day1, a: 'open' },
    ])
  );
  assert.deepEqual(s1.log.map((e) => e.kind), ['open']);
});

test('invalid targets: own gift, gift nobody holds', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const s1 = settle(
    input(day1, s0, [], [act('aaaaaaaa', 'steal', joinId('aaaaaaaa'), { d: day1, at: at1(1) }), act('bbbbbbbb', 'steal', dayId('aaaaaaaa', day1), { d: day1, at: at1(2) })])
  );
  assert.deepEqual(holding(s1), holding(s0));
  assert.deepEqual(events(s1, 'steal_failed').map((e) => [e.thief, e.reason]), [['aaaaaaaa', 'own'], ['bbbbbbbb', 'gone']]);
});

test('paid cosmetics (gold box, big table) never change outcomes', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const acts = [act('aaaaaaaa', 'steal', joinId('cccccccc'), { d: day1, at: at1(5) }), act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(1) })];
  const plain = settle(input(day1, s0, [], acts));
  const fancy = settle(
    input(day1, s0, [], acts, [
      { key: `gold:${T}:${joinId('aaaaaaaa')}`, at: at1(0) },
      { key: `gold:${T}:${joinId('cccccccc')}`, at: at1(0) },
      { key: `big:${T}`, at: at1(0) },
    ])
  );
  assert.deepEqual(holding(fancy), holding(plain));
  assert.deepEqual(fancy.log.map((e) => e.kind), plain.log.map((e) => e.kind));
  assert.equal(fancy.big, true);
  assert.equal(plain.big, false);
  // 金色礼盒跟着礼物走
  assert.equal(seatOf(fancy, 'bbbbbbbb').gift.id, joinId('cccccccc'));
  assert.equal(seatOf(fancy, 'bbbbbbbb').gift.gold, true);
});

test('Christmas Eve settlement is final, has awards, and nothing changes afterwards', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc'], '20261222');
  const s1 = settle(input('20261223', s0, [], [act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: '20261223', at: start('20261223') + 1 })]));
  const eve = '20261224';
  const fin = settle(input(eve, s1, [], [act('cccccccc', 'steal', joinId('bbbbbbbb'), { d: eve, at: start(eve) + 1 })]));
  assert.equal(fin.final, true);
  assert.ok(fin.awards);
  assert.deepEqual(fin.awards!.topThief, { entries: ['aaaaaaaa', 'cccccccc'], value: 1 });
  assert.deepEqual(fin.awards!.mostRobbed, { entries: ['aaaaaaaa', 'bbbbbbbb'], value: 1 });
  const tierOf = (id: string) => CATALOG.find((g) => g.id === id)!.tier;
  const ranks = ['cursed', 'meh', 'good', 'great'];
  const worst = Math.min(...fin.seats.map((x) => ranks.indexOf(tierOf(x.gift.type))));
  assert.equal(fin.awards!.worstGift.tier, ranks[worst]);
  assert.deepEqual(fin.awards!.worstGift.entries, fin.seats.filter((x) => ranks.indexOf(tierOf(x.gift.type)) === worst).map((x) => x.entry));
  for (const x of fin.seats) assert.equal(x.todayGift, '');
  // 之后再结（包括带着新行动）原样返回
  const after = settle(input('20261225', fin, [seat('dddddddd')], [act('bbbbbbbb', 'steal', joinId('aaaaaaaa'), { d: '20261225', at: start('20261225') + 1 })]));
  assert.deepEqual(after, fin);
  assert.throws(() => settle(input('20261225', s1, [], [])), /最终锁定日/);
});

test('awards are empty when nobody stole', () => {
  const fin = settle(input('20261224', null, [seat('aaaaaaaa')]));
  assert.deepEqual(fin.awards!.topThief, { entries: [], value: 0 });
  assert.deepEqual(fin.awards!.mostRobbed, { entries: [], value: 0 });
  assert.deepEqual(fin.awards!.worstGift.entries, ['aaaaaaaa']);
});

test('settling backwards or another table\'s state throws', () => {
  const s0 = seated(['aaaaaaaa']);
  assert.throws(() => settle(input(D0, s0, [])), /已经结算到/);
  assert.throws(() => settle({ ...input(day1, s0, []), table: { id: 'zzzzzzzzzz', tz: TZ } }), /不是/);
});

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

test('idempotent and pure: same input twice → identical output, input untouched', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const inp = deepFreeze(
    input(day1, s0, [seat('dddddddd', 5)], [
      act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) }),
      act('bbbbbbbb', 'open', undefined, { d: day1, at: at1(2) }),
      act('cccccccc', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(3) }),
    ])
  );
  const before = JSON.stringify(inp);
  const a = settle(inp);
  const b = settle(inp);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(inp), before);
  // 输入顺序打乱结果也一样
  const shuffled = { ...inp, actions: [...inp.actions].reverse(), seats: [...inp.seats].reverse() };
  assert.deepEqual(settle(shuffled), a);
});

/** 小的确定性随机数，只给模拟测试用 */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test('simulation: 24 random nights keep invariants (one gift each, unique, steal counts consistent)', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = rng(seed);
    const players = Array.from({ length: 2 + Math.floor(r() * 9) }, (_, i) => `p${String(i).padStart(7, '0')}`);
    let s: TableState | null = null;
    let day = '20261201';
    let totalStole = 0;
    while (day <= '20261224') {
      const seats = players.filter((_, i) => i <= Math.floor((Number(day.slice(6)) / 3) * 2) + 1).map((e) => ({ entry: e, name: e, joined: start('20261201') + players.indexOf(e) * 1000 }));
      const held = s ? s.seats.map((x) => x.gift.id) : [];
      const actions: ActionRecord[] = [];
      for (const p of seats) {
        const roll = r();
        if (roll < 0.3) actions.push(act(p.entry, 'open', undefined, { d: day, at: start(day) + Math.floor(r() * 80_000_000) }));
        else if (roll < 0.8 && held.length) actions.push(act(p.entry, 'steal', held[Math.floor(r() * held.length)], { d: day, at: start(day) + Math.floor(r() * 80_000_000) }));
      }
      const paid: PaidUnlock[] = held.length && r() < 0.3 ? [{ key: `lock:${T}:${day}:${held[0]}`, at: start(day) }] : [];
      const next: TableState = settle(input(day, s, seats, actions, paid));
      assertOneGiftEach(next);
      const won = events(next, 'steal').length;
      totalStole += won;
      assert.equal(next.seats.reduce((n, x) => n + x.stole, 0), totalStole);
      assert.equal(next.seats.reduce((n, x) => n + x.robbed, 0), totalStole);
      // 被抢的礼物一晚只 +1
      for (const e of events(next, 'steal')) assert.equal(events(next, 'steal').filter((x) => x.gift === e.gift).length, 1);
      for (const x of next.seats) assert.equal(x.gift.locked, x.gift.steals >= 3);
      // 每一次成功的抢都恰好出现在一条链或圈里
      assert.deepEqual(next.chains.flatMap((c) => c.taken.map((g) => g.id)).sort(), events(next, 'steal').map((e) => e.gift).sort());
      assert.deepEqual(settle(input(day, s, seats, actions, paid)), next);
      s = next;
      day = addDays(day, 1);
    }
    assert.equal(s!.final, true);
  }
});

test('seat limit: only the first 8 to join are seated; the rest are ignored with one seat_full event each', async () => {
  const { SEAT_LIMIT, BIG_SEAT_LIMIT } = await import('../game/limits.ts');
  assert.equal(SEAT_LIMIT, 8);
  assert.equal(BIG_SEAT_LIMIT, 20);
  const board = Array.from({ length: 10 }, (_, i) => seat(`p${String(i).padStart(7, '0')}`, i * 10));
  const s0 = settle(input(D0, null, board));
  assert.equal(s0.seats.length, 8);
  assert.deepEqual(s0.seats.map((x) => x.entry), board.slice(0, 8).map((b) => b.entry));
  assert.deepEqual(events(s0, 'seat_full'), [
    { kind: 'seat_full', entry: 'p0000008', limit: 8 },
    { kind: 'seat_full', entry: 'p0000009', limit: 8 },
  ]);
  // 没坐进来的人的行动不认；第二天不再重复记
  const s1 = settle(input(day1, s0, board, [act('p0000009', 'steal', joinId('p0000000'), { d: day1, at: at1(1) })]));
  assert.equal(seatOf(s1, 'p0000000').gift.id, joinId('p0000000'));
  assert.deepEqual(s1.log, []);
  assert.deepEqual(s1.turnedAway, ['p0000008', 'p0000009']);
});

test('big table (paid before the cutoff) seats up to 20', () => {
  const board = Array.from({ length: 22 }, (_, i) => seat(`p${String(i).padStart(7, '0')}`, i * 10));
  const s0 = settle(input(D0, null, board, [], [{ key: `big:${T}`, at: start(D0) }]));
  assert.equal(s0.seats.length, 20);
  assert.equal(events(s0, 'seat_full').length, 2);
  // 先是普通桌坐满 8 人，之后买了大桌：之前没坐进来的人下次结算时坐进来
  const small = settle(input(D0, null, board));
  const grown = settle(input(day1, small, board, [], [{ key: `big:${T}`, at: at1(1) }]));
  assert.equal(grown.seats.length, 20);
  assert.deepEqual(grown.turnedAway, ['p0000020', 'p0000021']);
  assert.deepEqual(events(grown, 'join').map((e) => e.entry), board.slice(8, 20).map((b) => b.entry));
});

// ---------- 链和圈（需求分析师 12-04：礼物顺着链条往前挪一格，链头空出来的那件落到链尾手里） ----------

const ref = (e: string) => ({ id: joinId(e), type: joinGift(CATALOG, T, e).id });
const P5 = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee'];

test('long chain (5 players): each thief gets his victim\'s gift, the tail gets the head\'s gift', () => {
  const s0 = seated(P5);
  // A 抢 B、B 抢 C、C 抢 D、D 抢 E（交的顺序故意打乱）
  const s1 = settle(
    input(day1, s0, [], [
      act('cccccccc', 'steal', joinId('dddddddd'), { d: day1, at: at1(1) }),
      act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(2) }),
      act('dddddddd', 'steal', joinId('eeeeeeee'), { d: day1, at: at1(3) }),
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(4) }),
    ])
  );
  assert.deepEqual(holding(s1), {
    aaaaaaaa: joinId('bbbbbbbb'),
    bbbbbbbb: joinId('cccccccc'),
    cccccccc: joinId('dddddddd'),
    dddddddd: joinId('eeeeeeee'),
    eeeeeeee: joinId('aaaaaaaa'),
  });
  assert.deepEqual(s1.chains, [{ kind: 'chain', players: P5, taken: P5.slice(1).map(ref), headGift: ref('aaaaaaaa'), tailOpened: false }]);
  // 早报给链尾：抢他的是 D，换回的是链头 A 留下的那件
  const toTail = events(s1, 'steal').find((e) => e.victim === 'eeeeeeee')!;
  assert.deepEqual([toTail.thief, toTail.received], ['dddddddd', joinId('aaaaaaaa')]);
  assertOneGiftEach(s1);
});

test('cycle of 3: everyone gets the gift they stole, nothing left over', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd']);
  const s1 = settle(
    input(day1, s0, [], [
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(1) }),
      act('cccccccc', 'steal', joinId('aaaaaaaa'), { d: day1, at: at1(2) }),
      act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(3) }),
    ])
  );
  assert.deepEqual(holding(s1), { aaaaaaaa: joinId('bbbbbbbb'), bbbbbbbb: joinId('cccccccc'), cccccccc: joinId('aaaaaaaa'), dddddddd: joinId('dddddddd') });
  assert.deepEqual(s1.chains, [
    { kind: 'cycle', players: ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'], taken: [ref('bbbbbbbb'), ref('cccccccc'), ref('aaaaaaaa')], headGift: null, tailOpened: false },
  ]);
  assert.deepEqual(events(s1, 'discarded'), []);
  for (const e of ['aaaaaaaa', 'bbbbbbbb', 'cccccccc']) assert.deepEqual([seatOf(s1, e).stole, seatOf(s1, e).robbed, seatOf(s1, e).gift.steals], [1, 1, 1]);
});

test('two players stealing each other simply swap (a 2-player cycle)', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb']);
  const s1 = settle(
    input(day1, s0, [], [act('bbbbbbbb', 'steal', joinId('aaaaaaaa'), { d: day1, at: at1(1) }), act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(2) })])
  );
  assert.deepEqual(holding(s1), { aaaaaaaa: joinId('bbbbbbbb'), bbbbbbbb: joinId('aaaaaaaa') });
  assert.deepEqual(s1.chains, [{ kind: 'cycle', players: ['aaaaaaaa', 'bbbbbbbb'], taken: [ref('bbbbbbbb'), ref('aaaaaaaa')], headGift: null, tailOpened: false }]);
});

test('chain tail opens that night: tail keeps the new gift, the head\'s gift is void', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const s1 = settle(
    input(day1, s0, [], [
      act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) }),
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(2) }),
      act('cccccccc', 'open', undefined, { d: day1, at: at1(3) }),
    ])
  );
  assert.deepEqual(holding(s1), { aaaaaaaa: joinId('bbbbbbbb'), bbbbbbbb: joinId('cccccccc'), cccccccc: dayId('cccccccc', day1) });
  assert.deepEqual(events(s1, 'discarded'), [{ kind: 'discarded', gift: joinId('aaaaaaaa'), giftType: ref('aaaaaaaa').type, from: 'cccccccc' }]);
  assert.deepEqual(s1.chains, [{ kind: 'chain', players: ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'], taken: [ref('bbbbbbbb'), ref('cccccccc')], headGift: ref('aaaaaaaa'), tailOpened: true }]);
  assert.ok(!s1.seats.some((x) => x.gift.id === joinId('aaaaaaaa')));
});

test('counting: a gift handed down the chain is not "stolen" and does not count toward the 3-steal cap', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const prev = structuredClone(s0);
  seatOf(prev, 'aaaaaaaa').gift.steals = 2; // 链头那件已被抢过 2 次
  const s1 = settle(
    input(day1, prev, [], [act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) }), act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(2) })])
  );
  const tailGift = seatOf(s1, 'cccccccc').gift;
  assert.equal(tailGift.id, joinId('aaaaaaaa'));
  assert.deepEqual([tailGift.steals, tailGift.locked], [2, false]);
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.steals, 1);
  assert.equal(seatOf(s1, 'bbbbbbbb').gift.steals, 1);
  assert.deepEqual(events(s1, 'maxed'), []);
  // 被抢的只有 B、C 各一次；A（链头）没被抢
  assert.deepEqual(['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map((e) => seatOf(s1, e).robbed), [0, 1, 1]);
});

test('a 3-steal locked gift stays locked wherever it is handed, and its holder may still steal', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const prev = structuredClone(s0);
  seatOf(prev, 'aaaaaaaa').gift.steals = 3;
  seatOf(prev, 'aaaaaaaa').gift.locked = true;
  // 手里是锁死礼物的 A 去抢 B：可以；锁死那件顺延给 B，仍然锁死
  const s1 = settle(input(day1, prev, [], [act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) })]));
  assert.equal(seatOf(s1, 'aaaaaaaa').gift.id, joinId('bbbbbbbb'));
  assert.deepEqual(seatOf(s1, 'bbbbbbbb').gift, { ...seatOf(prev, 'aaaaaaaa').gift });
  const day2 = addDays(day1, 1);
  const s2 = settle(input(day2, s1, [], [act('cccccccc', 'steal', joinId('aaaaaaaa'), { d: day2, at: start(day2) + 1 })]));
  assert.equal(events(s2, 'steal_failed')[0]!.reason, 'maxed');
  assert.equal(seatOf(s2, 'bbbbbbbb').gift.id, joinId('aaaaaaaa'));
});

test('anti-theft lock does not protect the owner\'s own give-away: owner steals elsewhere, his locked gift goes to his victim', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']);
  const a = joinId('aaaaaaaa');
  const s1 = settle(
    input(
      day1,
      s0,
      [],
      [act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(1) }), act('cccccccc', 'steal', a, { d: day1, at: at1(2) })],
      [{ key: `lock:${T}:${day1}:${a}`, at: at1(0) }]
    )
  );
  // A 的锁挡住了 C，但 A 自己把那件让给了 B
  assert.deepEqual(holding(s1), { aaaaaaaa: joinId('bbbbbbbb'), bbbbbbbb: a, cccccccc: joinId('cccccccc') });
  assert.equal(events(s1, 'steal_failed')[0]!.reason, 'anti_theft');
  assert.deepEqual(seatOf(s1, 'bbbbbbbb').gift, { id: a, type: ref('aaaaaaaa').type, steals: 0, locked: false, gold: false });
  assert.deepEqual(s1.chains, [{ kind: 'chain', players: ['aaaaaaaa', 'bbbbbbbb'], taken: [ref('bbbbbbbb')], headGift: ref('aaaaaaaa'), tailOpened: false }]);
});

test('chains: several shapes in one night, longest first; failed steals are not part of any chain', () => {
  const s0 = seated(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee', 'ffffffff']);
  const s1 = settle(
    input(day1, s0, [], [
      act('eeeeeeee', 'steal', joinId('ffffffff'), { d: day1, at: at1(1) }), // 两人的链
      act('aaaaaaaa', 'steal', joinId('bbbbbbbb'), { d: day1, at: at1(2) }), // 三人的链 A→B→C
      act('bbbbbbbb', 'steal', joinId('cccccccc'), { d: day1, at: at1(3) }),
      act('dddddddd', 'steal', joinId('cccccccc'), { d: day1, at: at1(4) }), // 输给 B，不进链
    ])
  );
  assert.deepEqual(s1.chains.map((c) => [c.kind, c.players]), [
    ['chain', ['aaaaaaaa', 'bbbbbbbb', 'cccccccc']],
    ['chain', ['eeeeeeee', 'ffffffff']],
  ]);
  const quiet = settle(input(day1, s0, [], []));
  assert.deepEqual(quiet.chains, []);
});
