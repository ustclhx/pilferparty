// 示例桌 /example 的固定数据：构建时用 game/ 的真实结算代码一晚一晚算出来（不是手写的局面）。
// 6 个人（有长名字）、有三人连环、有抢失败、有被抢满锁死、有金色礼盒、有防盗锁挡下，一直结算到平安夜。
import { CATALOG, FINAL_DAY, addDays, dayEnd, giftInstanceId, settle, type ActionRecord, type PaidUnlock, type SeatEntry, type TableState } from '../game/index.ts';

export const EXAMPLE_TABLE = 'example01';
export const EXAMPLE_NAME = 'Sneaky Raccoons';
export const EXAMPLE_TZ = 'America/New_York';
/** 第 1 天 */
export const EXAMPLE_START = '20261209';
/** 「今天」= 第 4 天（前三晚已结算：够把一件礼物抢满 3 次锁死） */
export const EXAMPLE_TODAY = addDays(EXAMPLE_START, 3);

const T = EXAMPLE_TABLE;
const TZ = EXAMPLE_TZ;
const P = {
  you: 'e0a1b2c3',
  maya: 'e1d4e5f6',
  leo: 'e2a7b8c9',
  priya: 'e3c0d1e2',
  sam: 'e4f3a4b5',
  jo: 'e5c6d7e8',
} as const;
type Who = keyof typeof P;
const NAMES: Record<Who, string> = { you: 'Christopher Long', maya: 'Maya', leo: 'Leo', priya: 'Priya', sam: 'Sam', jo: 'Jo' };
export const EXAMPLE_ME = P.you;

const start = (d: string) => dayEnd(TZ, addDays(d, -1));
export const EXAMPLE_CREATED = start(EXAMPLE_START) + 9 * 3_600_000;
const SEATS: SeatEntry[] = (Object.keys(P) as Who[]).map((w, i) => ({ entry: P[w], name: NAMES[w], joined: EXAMPLE_CREATED + (i + 1) * 60_000 }));

let seq = 0;
const act = (d: string, who: Who, a: 'open' | 'steal', g?: string, minute = 0): ActionRecord => ({
  id: `x${String(++seq).padStart(9, '0')}`,
  creator: P[who],
  at: start(d) + 10 * 3_600_000 + minute * 60_000 + seq,
  d,
  a,
  ...(g ? { g } : {}),
});
const held = (s: TableState | null, who: Who) => (s ? s.seats.find((x) => x.entry === P[who])!.gift.id : giftInstanceId(T, P[who], 'join'));

/** 一晚：按这一晚的行动结算，返回新局面 */
function night(prev: TableState | null, d: string, acts: ActionRecord[], paid: PaidUnlock[] = []): TableState {
  return settle({ table: { id: T, tz: TZ }, day: d, cutoff: dayEnd(TZ, d), prev, seats: SEATS, actions: acts, paid, catalog: CATALOG });
}

export interface ExampleFixture {
  table: string;
  name: string;
  tz: string;
  created: number;
  today: string;
  me: string;
  /** 座位（名字、入座时刻） */
  seats: SeatEntry[];
  /** 今天已出手的人（玩家编号） */
  moved: string[];
  /** 前三晚结算后的局面 = 第 4 天早上的早报 */
  report: TableState;
  /** 你买了金色礼盒的那件 */
  goldKey: string;
  /** 平安夜结算后的最终局面 */
  final: TableState;
}

export function exampleFixture(): ExampleFixture {
  seq = 0;
  const d1 = EXAMPLE_START;
  const d2 = addDays(d1, 1);
  const d3 = addDays(d1, 2);
  // 第 1 晚：Leo 抢 Maya 的；Jo 拆
  let s = night(null, d1, [act(d1, 'leo', 'steal', held(null, 'maya')), act(d1, 'jo', 'open')]);
  const hot = held(s, 'leo'); // 这件之后再被抢两次，满 3 次锁死
  // 第 2 晚：Priya 抢走 Leo 手里那件；Sam 拆；你给自己那件买了金色礼盒
  const goldKey = `gold:${T}:${held(s, 'you')}`;
  s = night(s, d2, [act(d2, 'priya', 'steal', hot), act(d2, 'sam', 'open')], [{ key: goldKey, at: start(d2) + 3_600_000 }]);
  // 第 3 晚：Maya 抢 Priya 手里那件（第 3 次，锁死），Priya 抢 Sam、Sam 抢 Jo（四人连环 Maya→Priya→Sam→Jo）；
  // 你也去抢 Priya 手里那件，次数一样、Maya 先出手，你没抢到；Jo 去抢 Leo 的，Leo 买了防盗锁，被挡下
  const lockKey = `lock:${T}:${d3}:${held(s, 'leo')}`;
  s = night(
    s,
    d3,
    [
      act(d3, 'maya', 'steal', held(s, 'priya'), 0),
      act(d3, 'priya', 'steal', held(s, 'sam'), 1),
      act(d3, 'sam', 'steal', held(s, 'jo'), 2),
      act(d3, 'jo', 'steal', held(s, 'leo'), 3),
      act(d3, 'you', 'steal', held(s, 'priya'), 5),
    ],
    [{ key: goldKey, at: start(d2) + 3_600_000 }, { key: lockKey, at: start(d3) + 3_600_000 }]
  );
  const report = s;
  // 之后到平安夜：每天轮流有人拆、有人抢（抢不了锁死的就改拆），用同一份结算一晚一晚算
  const order: Who[] = ['you', 'maya', 'leo', 'priya', 'sam', 'jo'];
  let k = 0;
  for (let d = addDays(d3, 1); d <= FINAL_DAY; d = addDays(d, 1)) {
    const acts: ActionRecord[] = [];
    for (let i = 0; i < 3; i++) {
      const who = order[(k + i) % order.length]!;
      const target = order[(k + i + 2 + (k % 3)) % order.length]!;
      const tg = s.seats.find((x) => x.entry === P[target])!.gift;
      if ((k + i) % 3 === 0 || tg.locked || target === who) acts.push(act(d, who, 'open', undefined, i));
      else acts.push(act(d, who, 'steal', tg.id, i));
    }
    k++;
    s = night(s, d, acts, [{ key: goldKey, at: start(d2) + 3_600_000 }]);
  }
  return {
    table: T,
    name: EXAMPLE_NAME,
    tz: TZ,
    created: EXAMPLE_CREATED,
    today: EXAMPLE_TODAY,
    me: P.you,
    seats: SEATS,
    moved: [P.leo, P.sam],
    report,
    goldKey,
    final: s,
  };
}
