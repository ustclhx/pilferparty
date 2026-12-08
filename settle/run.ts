/**
 * 一次结算运行（云端 Worker 每 5 分钟一次，本机后备也用它）：
 *  1. 收记录（每次都做，1 次请求）：引擎的 play_records 只能列最新 100 条、不能翻页（引擎 records.ts adminRecords），
 *     所以每次把新出现的记录收进公共存储 pilfer-ops 集合（release_at 设到 2099 年，访客读不到，行动保持密封）。
 *     桌子索引按桌号分 SHARDS 份（t-0…），每张桌记着时区、建立时间、结到哪天、付费声明和还没结的行动。
 *     两次运行之间新记录超过 100 条会漏，记成「缺口」：缺口时间段里的那几天不结、发告警，人工核对后清掉再结。
 *  2. 结算：当地已过半夜、那天还没结的桌（以 pilfer/<桌号> 里的 day 为准），欠得最久的先结，一天一天补到平安夜；
 *     每次运行对外请求不超过 budget（Workers 免费版每次 50 次，默认留余量 45），结不完的下一次接着结。
 *     每桌每天一次 data_put 写早报 <桌号>-<YYYYMMDD> 和最新局面 <桌号>；结算是纯计算，重跑结果一样。
 *  3. 写收集状态和心跳 pilfer/ops-last-run；失败按种类发告警，同一种一小时最多一条。
 */
import { addDays, dayEnd, isValidTimeZone, localDay } from '../game/dates.ts';
import { CATALOG } from '../game/catalog.ts';
import { fnv1a32 } from '../game/draw.ts';
import { FINAL_DAY, settle } from '../game/settle.ts';
import type { GameEvent, Gift, PaidUnlock, SeatEntry, TableState } from '../game/types.ts';
import { RECORDS_LIMIT, type Adapter } from './adapter.ts';

export const COLLECTION = 'pilfer';
export const OPS = 'pilfer-ops';
export const HEARTBEAT_KEY = 'ops-last-run';
/** 收集用的私有条目：到这个时间才对访客公开（等于永远不公开） */
export const HIDDEN_UNTIL = '2099-01-01';
/** 桌子索引分几份 */
export const SHARDS = 4;
/** 每次运行对外请求的默认上限（Workers 免费版 50，留 5 次余量） */
export const DEFAULT_BUDGET = 45;
/** 一次运行最多发几条告警 */
const ALERT_MAX = 3;
const HOUR = 3_600_000;
/** 一条 data_put 最大 256KB，留点余量 */
const MAX_VALUE_BYTES = 240_000;
/** 每桌最多攒多少条没结的行动 / 付费声明（防刷） */
const MAX_PENDING = 500;

export interface OpsState {
  /** 已经收进来的记录里最新的建立时间 */
  seenUntil: number;
  /** 建立时间正好等于 seenUntil 的记录 id（同一毫秒去重） */
  seenIds: string[];
  /** 没收全的时间段 [from, to]（毫秒），人工核对后从这里删掉 */
  gaps: { from: number; to: number }[];
  /** 每种告警上次发的时间 */
  alerts: Record<string, number>;
  /** 云端 / 本机上次跑的时间（写进心跳） */
  beat: { worker_at?: number; local_at?: number };
}

export interface PendingAct {
  id: string;
  c: string;
  at: number;
  d: string;
  a: 'open' | 'steal';
  g?: string;
}

export interface PaidClaim {
  key: string;
  /** 付款的会员编号（完整的，m_…） */
  member: string;
}

export interface TableEntry {
  tz: string;
  created: number;
  /** 已经结到哪天（以公共存储里的局面为准，这里只用来排队和清理） */
  settled: string | null;
  final?: boolean;
  bad?: string;
  paid: PaidClaim[];
  /** 还没结算的行动 */
  acts: PendingAct[];
  /** 要查要不要自动退款的防盗锁（那一晚结算时没生效：声明收晚了，或当时核对不到） */
  checks?: RefundCheck[];
  /** 等着附进下一次早报的说明（自动退款） */
  notes?: GameEvent[];
}

export interface RefundCheck extends PaidClaim {
  /** 锁的是哪一晚 */
  day: string;
  /** 上次核对不到付款的时间（核对不到的一小时查一次，别每 5 分钟都查） */
  tried?: number;
}

/** 自动退款的账本（pilfer-ops/refunds）：同一笔（key + 会员）只退一次 */
export type RefundLedger = Record<string, { member: string; key: string; amount: number; status: 'granting' | 'done'; at: number }>;

export type Shard = Record<string, TableEntry>;

export interface Failure {
  kind: string;
  table?: string;
  message: string;
}

export interface RunOptions {
  site: string;
  now: number;
  by: 'worker' | 'local';
  /** 这次运行对外请求的上限（含告警），默认 45 */
  budget?: number;
  catalog?: readonly Gift[];
  finalDay?: string;
  /** 发告警（没配就不发） */
  alert?: (payload: Record<string, unknown>) => Promise<void>;
}

export interface RunResult {
  collected: number;
  settled: { table: string; day: string }[];
  failures: Failure[];
  alerted: string[];
  overdue: string[];
  /** 这次自动退款的 */
  refunded: { table: string; key: string; member: string; credits: number }[];
  /** 还有几张桌该结、这次预算不够留到下次 */
  deferred: number;
  /** 这次一共发了几次对外请求（引擎 + 告警） */
  requests: number;
}

export const shardOf = (table: string) => fnv1a32(table) % SHARDS;
const shardKey = (i: number) => `t-${i}`;
const isTableId = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9]{4,24}$/.test(s);
const isDayStr = (s: unknown): s is string => typeof s === 'string' && /^\d{8}$/.test(s);
const isMember = (s: unknown): s is string => typeof s === 'string' && /^m_[0-9a-f]{8,40}$/.test(s);

/** 某桌最后一个可以结算的日子（当地已过半夜的最近一天，最多到平安夜） */
export function lastDueDay(tz: string, now: number, finalDay = FINAL_DAY): string {
  const yesterday = addDays(localDay(tz, now), -1);
  return yesterday < finalDay ? yesterday : finalDay;
}

const nextDay = (e: TableEntry) => (e.settled ? addDays(e.settled, 1) : localDay(e.tz, e.created));

function addCheck(e: TableEntry, c: RefundCheck) {
  e.checks ??= [];
  if (e.checks.length < MAX_PENDING && !e.checks.some((x) => x.key === c.key && x.member === c.member)) e.checks.push(c);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 积分流水里的退款说明（引擎取前 60 字） */
export const refundReason = (day: string) => `Pilfer Party: lock didn't apply on ${MONTHS[Number(day.slice(4, 6)) - 1]} ${Number(day.slice(6, 8))} — refunded`.slice(0, 60);
/** 核对不到付款的防盗锁声明，过了那晚多久放弃并告警 */
const UNVERIFIED_GIVE_UP_MS = 24 * HOUR;

/** 第 1 步：把新记录收进桌子索引。返回收进来几条 */
export async function collect(ad: Adapter, ops: OpsState, shards: Shard[], failures: Failure[]): Promise<number> {
  const recs = (await ad.latestRecords()).slice().sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? 1 : -1));
  const seen = new Set(ops.seenIds);
  const fresh = recs.filter((r) => r.created_at > ops.seenUntil || (r.created_at === ops.seenUntil && !seen.has(r.id)));
  if (recs.length >= RECORDS_LIMIT) {
    const oldest = recs[recs.length - 1]!.created_at;
    // 拿回来的 100 条全是新的：上次看到的和这 100 条之间可能还有没拿到的
    if (oldest > ops.seenUntil) {
      ops.gaps.push({ from: ops.seenUntil, to: oldest });
      failures.push({ kind: 'records_gap', message: `两次运行之间新记录超过 ${RECORDS_LIMIT} 条，${new Date(ops.seenUntil).toISOString()} 到 ${new Date(oldest).toISOString()} 之间可能漏了记录` });
    }
  }
  const entryOf = (t: string) => shards[shardOf(t)]![t];
  // 从旧到新：桌子记录先于它的行动和付费声明
  for (const r of [...fresh].reverse()) {
    const x = (r.data ?? {}) as Record<string, unknown>;
    if (x.kind === 'table') {
      if (!isTableId(r.id) || entryOf(r.id)) continue;
      const tz = String(x.tz ?? '');
      shards[shardOf(r.id)]![r.id] = { tz, created: r.created_at, settled: null, paid: [], acts: [], ...(isValidTimeZone(tz) ? {} : { bad: `时区不认识：${tz.slice(0, 40)}` }) };
    } else if (x.kind === 'paid' && typeof x.key === 'string') {
      // 声明里的会员编号要和建记录的人对得上（creator = 会员编号末 8 位），防止拿别人的付款冒充
      if (!isMember(x.member) || x.member.slice(-8) !== r.creator) continue;
      const e = entryOf(x.key.split(':')[1] ?? '');
      if (!e) continue;
      const lockDay = x.key.startsWith('lock:') ? (x.key.split(':')[2] ?? '') : '';
      if (lockDay && ((e.settled && lockDay <= e.settled) || e.final)) {
        // 那一晚已经结完才收到的防盗锁声明：锁没生效，看要不要自动退款
        addCheck(e, { key: x.key, member: x.member, day: lockDay });
      } else if (e.paid.length < MAX_PENDING && !e.paid.some((p) => p.key === x.key && p.member === x.member)) e.paid.push({ key: x.key, member: x.member });
    } else if (x.kind === 'act' && isTableId(x.t) && isDayStr(x.d) && (x.a === 'open' || x.a === 'steal')) {
      const e = entryOf(x.t);
      if (!e || e.final || (e.settled && x.d <= e.settled) || e.acts.length >= MAX_PENDING || e.acts.some((a) => a.id === r.id)) continue;
      e.acts.push({ id: r.id, c: r.creator, at: r.created_at, d: x.d, a: x.a, ...(typeof x.g === 'string' ? { g: x.g.slice(0, 80) } : {}) });
    }
  }
  if (fresh.length) {
    const newest = fresh[0]!.created_at;
    const atNewest = fresh.filter((r) => r.created_at === newest).map((r) => r.id);
    ops.seenIds = newest > ops.seenUntil ? atNewest : [...ops.seenIds, ...atNewest];
    ops.seenUntil = Math.max(ops.seenUntil, newest);
  }
  return fresh.length;
}

export async function runSettlement(ad: Adapter, o: RunOptions): Promise<RunResult> {
  const catalog = o.catalog ?? CATALOG;
  const finalDay = o.finalDay ?? FINAL_DAY;
  const budget = o.budget ?? DEFAULT_BUDGET;
  // 最后还要：写收集状态 1 次 + 写心跳 1 次 + 告警最多 ALERT_MAX 次
  const reserve = 2 + ALERT_MAX;
  const res: RunResult = { collected: 0, settled: [], refunded: [], failures: [], alerted: [], overdue: [], deferred: 0, requests: 0 };

  const ops: OpsState = { seenUntil: 0, seenIds: [], gaps: [], alerts: {}, beat: {}, ...((await ad.getData<OpsState>(OPS, 'state')) ?? {}) };
  const seenBefore = { seenUntil: ops.seenUntil, seenIds: ops.seenIds };
  const shards: Shard[] = [];
  for (let i = 0; i < SHARDS; i++) shards.push((await ad.getData<Shard>(OPS, shardKey(i))) ?? {});
  res.collected = await collect(ad, ops, shards, res.failures);

  const tables = shards.flatMap((s) => Object.entries(s));
  const due = tables
    .filter(([, e]) => !e.bad && !e.final && nextDay(e) <= lastDueDay(e.tz, o.now, finalDay))
    .sort((a, b) => dayEnd(a[1].tz, nextDay(a[1])) - dayEnd(b[1].tz, nextDay(b[1])) || (a[0] < b[0] ? -1 : 1));
  const unlockCache = new Map<string, Map<string, { at: number; amount: number }>>();
  const unlocksOf = async (member: string) => {
    if (!unlockCache.has(member)) unlockCache.set(member, await ad.memberUnlocks(member));
    return unlockCache.get(member)!;
  };
  for (let i = 0; i < due.length; i++) {
    const [id, e] = due[i]!;
    const members = new Set(e.paid.map((p) => p.member).filter((m) => !unlockCache.has(m)));
    // 这张桌至少要：读最新局面 1 + 读座位 1 + 写第一天 1 + 每个付款人查 1（再往后补的天每天 1，循环里再看预算）
    if (ad.used() + 3 + members.size + reserve > budget) {
      res.deferred = due.length - i;
      break;
    }
    try {
      await settleTable(id, e);
    } catch (err) {
      res.failures.push({ kind: 'table', table: id, message: String((err as Error).message ?? err).slice(0, 300) });
    }
  }

  async function settleTable(id: string, e: TableEntry) {
    let state = await ad.getData<TableState>(COLLECTION, id);
    let day = state ? addDays(state.day, 1) : nextDay(e);
    const last = lastDueDay(e.tz, o.now, finalDay);
    let seats: SeatEntry[] | null = null;
    while (day <= last && !state?.final) {
      // 预算只够再写一次就停（读座位、查付款都已经算在开头那次里）
      if (seats && ad.used() + 1 + reserve > budget) break;
      const start = dayEnd(e.tz, addDays(day, -1));
      const cutoff = dayEnd(e.tz, day);
      const gap = ops.gaps.find((g) => g.from < cutoff && g.to > start - HOUR);
      if (gap) {
        res.failures.push({ kind: 'records_gap', table: id, message: `${day} 的行动可能没收全（缺口 ${new Date(gap.from).toISOString()}～${new Date(gap.to).toISOString()}），先不结` });
        break;
      }
      seats ??= await ad.seats(id);
      const paid: PaidUnlock[] = [];
      for (const p of e.paid) {
        const u = (await unlocksOf(p.member)).get(p.key);
        if (u) paid.push({ key: p.key, at: u.at });
      }
      const actions = e.acts.filter((a) => a.d === day).map((a) => ({ id: a.id, creator: a.c, at: a.at, d: a.d, a: a.a, ...(a.g ? { g: a.g } : {}) }));
      const out = settle({ table: { id, tz: e.tz }, day, cutoff, prev: state, seats, actions, paid, catalog, finalDay, notes: e.notes ?? [] });
      // 早报在前：中途断了，下次读到的最新局面还是旧的，会把这天重算一遍（结果一样）
      await ad.putData(COLLECTION, [
        { key: `${id}-${day}`, value: out },
        { key: id, value: out },
      ]);
      res.settled.push({ table: id, day });
      state = out;
      e.notes = [];
      // 这一晚的防盗锁当时核对不到付款（引擎一次查不全等）：锁没生效，之后再核对，真付了就自动退
      for (const p of e.paid) if (p.key.startsWith('lock:') && (p.key.split(':')[2] ?? '') === day && !paid.some((x) => x.key === p.key)) addCheck(e, { ...p, day });
      // 用过的付费声明：防盗锁过了那天就没用了；这一晚截止前付的金色礼盒、大桌已经记进局面。
      // 截止后才付的（零点后、这一晚还没结时买的）留着，下一晚再算，不能当成用过了丢掉
      const applied = paid.filter((x) => x.at < cutoff);
      e.paid = e.paid.filter((p) => !applied.some((x) => x.key === p.key) && !(p.key.startsWith('lock:') && (p.key.split(':')[2] ?? '') <= day));
      day = addDays(day, 1);
    }
    if (state) {
      e.settled = state.day;
      if (state.final) e.final = true;
      e.acts = e.acts.filter((a) => a.d > state!.day);
    }
  }

  // 自动退款：那一晚结算前就付了、因为我们这边的原因没生效的防盗锁，退回同样的积分（同一笔只退一次）
  let ledger: RefundLedger | null = null;
  let ledgerDirty = false;
  const withChecks = tables.filter(([, e]) => e.checks?.length);
  if (withChecks.length && ad.used() + 1 + reserve <= budget) ledger = (await ad.getData<RefundLedger>(OPS, 'refunds')) ?? {};
  for (const [id, e] of ledger ? withChecks : []) {
    for (const c of [...e.checks!]) {
      // 一笔最多：查付款 1 + 读那天早报 1 + 记账 1 + 退积分 1
      if (ad.used() + 4 + reserve > budget) break;
      const done = () => (e.checks = e.checks!.filter((x) => x !== c));
      const lid = `${c.key}|${c.member}`;
      if (ledger![lid]) {
        if (ledger![lid]!.status === 'granting') res.failures.push({ kind: 'refund_failed', table: id, message: `退 ${c.key}（会员 ${c.member}）上次中途断了，账上是 granting，请人工核对` });
        done();
        continue;
      }
      if (c.tried && o.now - c.tried < HOUR) continue;
      const cutoff = dayEnd(e.tz, c.day);
      const u = (await unlocksOf(c.member)).get(c.key);
      if (!u) {
        if (o.now - cutoff > UNVERIFIED_GIVE_UP_MS) {
          res.failures.push({ kind: 'unverified_paid', table: id, message: `防盗锁 ${c.key}（会员 ${c.member}）查不到付款记录，没退款，请人工核对` });
          done();
        } else c.tried = o.now;
        continue;
      }
      // cutoff 之后才付的：用户自己晚了（页面已挡），不退
      if (u.at >= cutoff || u.amount <= 0) {
        done();
        continue;
      }
      // 那一晚他自己拆了新的或抢走了别人的：这件本来就离手、锁照规则作废，不退
      const report = await ad.getData<TableState>(COLLECTION, `${id}-${c.day}`);
      if (!report) continue;
      const owner = c.member.slice(-8);
      if (report.log.some((x) => (x.kind === 'open' && x.entry === owner) || (x.kind === 'steal' && x.thief === owner))) {
        done();
        continue;
      }
      // 先记账再退：万一退到一半断了，账上是 granting，告警人工核对，不会退两次
      ledger![lid] = { member: c.member, key: c.key, amount: u.amount, status: 'granting', at: o.now };
      await ad.putData(OPS, [{ key: 'refunds', value: ledger, release_at: HIDDEN_UNTIL }]);
      ledgerDirty = true;
      try {
        await ad.grantCredits(c.member, u.amount, refundReason(c.day));
        ledger![lid]!.status = 'done';
        res.refunded.push({ table: id, key: c.key, member: c.member, credits: u.amount });
        const gift = c.key.split(':').slice(3).join(':');
        if (!e.final) (e.notes ??= []).push({ kind: 'refund', entry: owner, item: 'lock', gift, day: c.day, credits: u.amount });
      } catch (err) {
        res.failures.push({ kind: 'refund_failed', table: id, message: `退 ${c.key}（会员 ${c.member}）${u.amount} 积分没成功，账上记成 granting，请人工核对后处理：${String((err as Error).message ?? err).slice(0, 200)}` });
      }
      done();
    }
  }

  // 超过 2 小时还没结的桌
  for (const [id, e] of tables) {
    if (e.bad || e.final) continue;
    const next = nextDay(e);
    if (next <= lastDueDay(e.tz, o.now, finalDay) && o.now - dayEnd(e.tz, next) > 2 * HOUR) res.overdue.push(id);
  }
  if (res.overdue.length) res.failures.push({ kind: 'overdue', message: `${res.overdue.length} 张桌超过 2 小时没结算` });
  for (const [id, e] of tables) if (e.bad && !ops.alerts[`bad:${id}`]) res.failures.push({ kind: `bad:${id}`, table: id, message: e.bad });

  // 写收集状态（索引 + 读到哪了）。有一份超过单条上限就整批不写：下次从同一位置重收，已经写好的结算结果不受影响
  ops.beat = { ...ops.beat, [`${o.by}_at`]: o.now };
  const items = [
    ...shards.map((s, i) => ({ key: shardKey(i), value: s as unknown, release_at: HIDDEN_UNTIL })),
    { key: 'state', value: ops as unknown, release_at: HIDDEN_UNTIL },
    ...(ledgerDirty ? [{ key: 'refunds', value: ledger as unknown, release_at: HIDDEN_UNTIL }] : []),
  ];
  const tooBig = items.find((it) => JSON.stringify(it.value).length > MAX_VALUE_BYTES);
  if (tooBig) res.failures.push({ kind: 'buffer_full', message: `pilfer-ops/${tooBig.key} 超过单条上限，这次收集没有写入（要加分片数 SHARDS）` });

  // 告警：同一种一小时最多一条，一次运行最多 ALERT_MAX 条
  const kinds = [...new Set(res.failures.map((f) => f.kind))];
  let requests = 0;
  for (const kind of kinds) {
    if (res.alerted.length >= ALERT_MAX || !o.alert) break;
    if (o.now - (ops.alerts[kind] ?? 0) < HOUR) continue;
    const list = res.failures.filter((f) => f.kind === kind);
    requests++;
    try {
      await o.alert({
        site: o.site,
        by: o.by,
        kind: kind.startsWith('bad:') ? 'bad_table' : kind,
        failed_tables: list.filter((f) => f.table).length,
        tables: list.map((f) => f.table).filter(Boolean).slice(0, 20),
        summary: list.slice(0, 5).map((f) => f.message).join(' | ').slice(0, 1000),
        at: new Date(o.now).toISOString(),
      });
      ops.alerts[kind] = o.now;
      res.alerted.push(kind);
    } catch {
      // 告警本身发不出去：下次运行再试
    }
  }

  // 超了：只记告警节流和心跳时间，读到哪了不往前挪，下次从同一位置重收
  await ad.putData(
    OPS,
    tooBig
      ? [{ key: 'state', value: { ...ops, ...seenBefore }, release_at: HIDDEN_UNTIL }, ...(ledgerDirty ? [{ key: 'refunds', value: ledger as unknown, release_at: HIDDEN_UNTIL }] : [])]
      : items
  );
  await ad.putData(COLLECTION, [
    {
      key: HEARTBEAT_KEY,
      value: { ...ops.beat, at: o.now, by: o.by, settled: res.settled.length, deferred: res.deferred, failed: res.failures.filter((f) => f.table).length, overdue: res.overdue.length },
    },
  ]);
  res.requests = ad.used() + requests;
  return res;
}
