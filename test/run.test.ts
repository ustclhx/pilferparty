import assert from 'node:assert/strict';
import { test } from 'node:test';
import { engineAdapter, SEAT_EPOCH, type RawRecord } from '../settle/adapter.ts';
import { EngineError, mcpClient, type ToolCall } from '../settle/engine.ts';
import { COLLECTION, DEFAULT_BUDGET, HEARTBEAT_KEY, HIDDEN_UNTIL, OPS, runSettlement, SHARDS, type OpsState, type Shard } from '../settle/run.ts';
import { dayEnd } from '../game/dates.ts';
import { giftInstanceId } from '../game/draw.ts';
import type { TableState } from '../game/types.ts';

const SITE = 'pilferparty.com';
const T = 'tbl2345678';
const TZ = 'America/Chicago';

/** 内存里的假引擎：实现结算用到的几个 MCP 工具，形状照引擎源码 */
function fakeEngine() {
  const records: RawRecord[] = [];
  const data = new Map<string, { value: unknown; release_at?: string }>();
  const seats = new Map<string, { name: string; score: number; player: string }[]>();
  const unlocked = new Map<string, Record<string, { amount: number; at: number }>>();
  const calls: string[] = [];
  const grants: { member: string; amount: number; reason: string }[] = [];
  /** 写到这些键时抛错（模拟写了一半断掉），之前的条目已经写进去 */
  const breakPut = new Set<string>();
  const call: ToolCall = async <R>(name: string, a: Record<string, unknown>): Promise<R> => {
    calls.push(name);
    assert.equal(a.site, SITE);
    if (name === 'play_records') {
      assert.equal(a.filter, 'all');
      assert.equal(a.game, 'pilfer');
      const items = [...records].sort((x, y) => y.created_at - x.created_at).slice(0, Math.min(100, Number(a.limit) || 20));
      return { filter: 'all', items } as R;
    }
    if (name === 'play_report') {
      const scope = String(a.scope);
      const t = scope.slice(2, -'-seats'.length);
      const entries = (seats.get(t) ?? []).map((e, i) => ({ rank: i + 1, ...e }));
      return { board: entries.length ? { entries } : null, tally: {} } as R;
    }
    if (name === 'data_get') {
      const v = data.get(`${a.collection}/${a.key}`);
      if (!v) throw new EngineError('not_found', `not_found: 没有 ${a.collection}/${a.key}`);
      return { collection: a.collection, key: a.key, value: structuredClone(v.value) } as R;
    }
    if (name === 'data_put') {
      for (const it of a.items as { key: string; value: unknown; release_at?: string }[]) {
        if (breakPut.has(`${a.collection}/${it.key}`)) throw new EngineError('http', 'data_put: HTTP 503');
        data.set(`${a.collection}/${it.key}`, { value: structuredClone(it.value), release_at: it.release_at });
      }
      return { ok: true } as R;
    }
    if (name === 'credits_grant') {
      grants.push({ member: String(a.member), amount: Number(a.amount), reason: String(a.reason) });
      return { ok: true, balance: 0 } as R;
    }
    if (name === 'credits_history') return { balance: {}, history: [], unlocked: unlocked.get(String(a.member)) ?? {} } as R;
    throw new Error(`unexpected tool ${name}`);
  };
  let n = 0;
  const rec = (creator: string, at: number, d: Record<string, unknown>, id?: string) => {
    const r = { id: id ?? `rec${String(++n).padStart(7, '0')}`, created_at: at, creator, data: d };
    records.push(r);
    return r;
  };
  return { call, records, data, seats, unlocked, calls, rec, breakPut, grants };
}

const D = '20261210';
const dayStart = dayEnd(TZ, '20261209');
const cutoff = dayEnd(TZ, D);

function setupTable(f: ReturnType<typeof fakeEngine>) {
  f.rec('aaaaaaaa', dayStart + 1000, { kind: 'table', name: 'Jolly Elves', tz: TZ, created: dayStart + 1000 }, T);
  f.seats.set(T, [
    { name: 'Ann', score: (dayStart + 2000 - SEAT_EPOCH) / 1000, player: 'aaaaaaaa' },
    { name: 'Bob', score: (dayStart + 3000 - SEAT_EPOCH) / 1000, player: 'bbbbbbbb' },
    { name: 'Cat', score: (dayStart + 4000 - SEAT_EPOCH) / 1000, player: 'cccccccc' },
  ]);
}

test('end to end: collect, settle the due day, write report + latest + heartbeat; rerun is a no-op', async () => {
  const f = fakeEngine();
  setupTable(f);
  const alerts: Record<string, unknown>[] = [];
  const opts = { site: SITE, by: 'worker' as const, alert: async (p: Record<string, unknown>) => void alerts.push(p) };
  // 当天还没过半夜：只收记录，不结算
  const r0 = await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff - 60_000 });
  assert.equal(r0.collected, 1);
  assert.deepEqual(r0.settled, []);
  // 白天交的行动
  f.rec('bbbbbbbb', dayStart + 10 * 3_600_000, { kind: 'act', t: T, d: D, a: 'steal', g: giftInstanceId(T, 'cccccccc', 'join') });
  f.rec('aaaaaaaa', dayStart + 11 * 3_600_000, { kind: 'act', t: T, d: D, a: 'open' });
  const r1 = await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff + 5 * 60_000 });
  assert.equal(r1.collected, 2);
  assert.deepEqual(r1.settled, [{ table: T, day: D }]);
  assert.deepEqual(r1.failures, []);
  const report = f.data.get(`${COLLECTION}/${T}-${D}`)!.value as TableState;
  const latest = f.data.get(`${COLLECTION}/${T}`)!.value as TableState;
  assert.deepEqual(report, latest);
  assert.equal(report.day, D);
  assert.equal(report.seats.find((s) => s.entry === 'bbbbbbbb')!.gift.id, giftInstanceId(T, 'cccccccc', 'join'));
  assert.equal(report.seats.find((s) => s.entry === 'aaaaaaaa')!.gift.id, giftInstanceId(T, 'aaaaaaaa', D));
  assert.deepEqual(report.seats.map((s) => s.name), ['Ann', 'Bob', 'Cat']);
  // 结算结果是公开的；收集用的条目对访客隐藏
  assert.equal(f.data.get(`${COLLECTION}/${T}`)!.release_at, undefined);
  for (const [k, v] of f.data) if (k.startsWith(`${OPS}/`)) assert.equal(v.release_at, HIDDEN_UNTIL, k);
  const beat = f.data.get(`${COLLECTION}/${HEARTBEAT_KEY}`)!.value as Record<string, number>;
  assert.equal(beat.worker_at, cutoff + 5 * 60_000);
  assert.equal(beat.settled, 1);
  // 同一时刻再跑：什么都不重写
  const snapshot = JSON.stringify(f.data.get(`${COLLECTION}/${T}`));
  const r2 = await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff + 10 * 60_000 });
  assert.equal(r2.collected, 0);
  assert.deepEqual(r2.settled, []);
  assert.equal(JSON.stringify(f.data.get(`${COLLECTION}/${T}`)), snapshot);
  assert.deepEqual(alerts, []);
});

test('catches up several missed days in order, then stops at Christmas Eve (final)', async () => {
  const f = fakeEngine();
  setupTable(f);
  const now = dayEnd(TZ, '20261226') + 3_600_000;
  const r = await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now });
  assert.equal(r.settled.length, 15); // 12-10 … 12-24
  assert.equal(r.settled[0]!.day, D);
  assert.equal(r.settled.at(-1)!.day, '20261224');
  const latest = f.data.get(`${COLLECTION}/${T}`)!.value as TableState;
  assert.equal(latest.final, true);
  assert.ok(latest.awards);
  const again = await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: now + 3_600_000 });
  assert.deepEqual(again.settled, []);
});

test('a write that stops after the report (before the latest state) is redone identically next run', async () => {
  const f = fakeEngine();
  setupTable(f);
  f.rec('bbbbbbbb', dayStart + 3_600_000, { kind: 'act', t: T, d: D, a: 'steal', g: giftInstanceId(T, 'cccccccc', 'join') });
  f.breakPut.add(`${COLLECTION}/${T}`);
  const r1 = await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: cutoff + 60_000 });
  assert.ok(r1.failures.some((x) => x.kind === 'table'));
  assert.ok(f.data.has(`${COLLECTION}/${T}-${D}`));
  assert.ok(!f.data.has(`${COLLECTION}/${T}`));
  const first = JSON.stringify(f.data.get(`${COLLECTION}/${T}-${D}`)!.value);
  f.breakPut.clear();
  const r2 = await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: cutoff + 6 * 60_000 });
  assert.deepEqual(r2.settled, [{ table: T, day: D }]);
  assert.equal(JSON.stringify(f.data.get(`${COLLECTION}/${T}-${D}`)!.value), first);
  assert.equal(JSON.stringify(f.data.get(`${COLLECTION}/${T}`)!.value), first);
  const s = f.data.get(`${COLLECTION}/${T}`)!.value as TableState;
  assert.equal(s.seats.find((x) => x.entry === 'bbbbbbbb')!.gift.id, giftInstanceId(T, 'cccccccc', 'join'));
});

const MEMBER = 'm_0123456789abcdef01';
const creatorOf = (m: string) => m.slice(-8);

test('paid anti-theft lock counts only if that member\'s credits_history shows the unlock before the cutoff', async () => {
  for (const paidAt of [cutoff - 1000, cutoff + 1000, null]) {
    const f = fakeEngine();
    setupTable(f);
    const g = giftInstanceId(T, 'cccccccc', 'join');
    const key = `lock:${T}:${D}:${g}`;
    f.rec(creatorOf(MEMBER), dayStart + 3_600_000, { kind: 'paid', key, member: MEMBER });
    if (paidAt !== null) f.unlocked.set(MEMBER, { [key]: { amount: 5, at: paidAt } });
    f.rec('bbbbbbbb', dayStart + 2 * 3_600_000, { kind: 'act', t: T, d: D, a: 'steal', g });
    await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: cutoff + 60_000 });
    const s = f.data.get(`${COLLECTION}/${T}`)!.value as TableState;
    const holder = s.seats.find((x) => x.gift.id === g)!.entry;
    assert.equal(holder, paidAt !== null && paidAt < cutoff ? 'cccccccc' : 'bbbbbbbb', `paidAt=${paidAt}`);
    assert.equal(f.calls.filter((c) => c === 'credits_history').length, 1, 'only the paying member is looked up');
  }
});

test('gold wrap paid after midnight, before that night was settled, shows up the next night (not dropped)', async () => {
  const f = fakeEngine();
  setupTable(f);
  const g = giftInstanceId(T, 'aaaaaaaa', 'join');
  const key = `gold:${T}:${g}`;
  const MEMBER_A = 'm_0000000000aaaaaaaa';
  f.rec(creatorOf(MEMBER_A), cutoff + 30_000, { kind: 'paid', key, member: MEMBER_A });
  f.unlocked.set(MEMBER_A, { [key]: { amount: 5, at: cutoff + 20_000 } });
  await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: cutoff + 60_000 });
  const s1 = f.data.get(`${COLLECTION}/${T}`)!.value as TableState;
  assert.equal(s1.day, D);
  assert.equal(s1.seats.find((x) => x.gift.id === g)!.gift.gold, false, 'paid after that night\'s cutoff: not that night');
  const next = dayEnd(TZ, '20261211');
  await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: next + 60_000 });
  const s2 = f.data.get(`${COLLECTION}/${T}`)!.value as TableState;
  assert.equal(s2.day, '20261211');
  assert.equal(s2.seats.find((x) => x.gift.id === g)!.gift.gold, true, 'kept for the next night instead of being dropped');
});

test('a paid claim naming someone else\'s member id is ignored without any lookup', async () => {
  const f = fakeEngine();
  setupTable(f);
  const g = giftInstanceId(T, 'cccccccc', 'join');
  const key = `lock:${T}:${D}:${g}`;
  f.unlocked.set(MEMBER, { [key]: { amount: 5, at: dayStart } });
  f.rec('ffffffff', dayStart + 3_600_000, { kind: 'paid', key, member: MEMBER });
  f.rec('bbbbbbbb', dayStart + 2 * 3_600_000, { kind: 'act', t: T, d: D, a: 'steal', g });
  await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: cutoff + 60_000 });
  const s = f.data.get(`${COLLECTION}/${T}`)!.value as TableState;
  assert.equal(s.seats.find((x) => x.gift.id === g)!.entry, 'bbbbbbbb');
  assert.ok(!f.calls.includes('credits_history'));
});

test('no paid claims → never touches credits_history', async () => {
  const f = fakeEngine();
  setupTable(f);
  await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now: cutoff + 60_000 });
  assert.ok(!f.calls.includes('credits_history'));
});

test('request budget: each run stays within 45 requests; the backlog is finished over following runs', async () => {
  const f = fakeEngine();
  const ids: string[] = [];
  for (let i = 0; i < 40; i++) {
    const id = `tb${String(i).padStart(8, '0')}`;
    ids.push(id);
    f.rec('aaaaaaaa', dayStart + 1000 + i, { kind: 'table', name: 'T', tz: TZ, created: dayStart + 1000 }, id);
    f.seats.set(id, [{ name: 'Ann', score: (dayStart + 2000 - SEAT_EPOCH) / 1000, player: 'aaaaaaaa' }]);
  }
  const alerts: Record<string, unknown>[] = [];
  let now = cutoff + 60_000;
  const done = new Set<string>();
  for (let run = 0; run < 10 && done.size < ids.length; run++) {
    const before = f.calls.length;
    const r = await runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now, alert: async (p) => void alerts.push(p) });
    const used = f.calls.length - before;
    assert.equal(r.requests, used + r.alerted.length);
    assert.ok(r.requests <= DEFAULT_BUDGET, `run ${run} used ${r.requests}`);
    assert.ok(r.settled.length > 0);
    for (const x of r.settled) done.add(x.table);
    if (done.size < ids.length) assert.equal(r.deferred, ids.length - done.size);
    now += 5 * 60_000;
  }
  assert.equal(done.size, ids.length);
});

test('more than 100 new records between runs: gap is recorded, the affected day is not settled, alert is throttled to once per hour', async () => {
  const f = fakeEngine();
  setupTable(f);
  const alerts: Record<string, unknown>[] = [];
  const opts = { site: SITE, by: 'worker' as const, alert: async (p: Record<string, unknown>) => void alerts.push(p) };
  await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: dayStart + 2 * 3_600_000 });
  for (let i = 0; i < 120; i++) f.rec(`p${String(i).padStart(7, '0')}`, dayStart + 3 * 3_600_000 + i * 1000, { kind: 'act', t: 'othertable', d: D, a: 'open' });
  const r = await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff + 60_000 });
  assert.deepEqual(r.settled, []);
  assert.ok(r.failures.some((x) => x.kind === 'records_gap' && x.table === T));
  assert.ok(alerts.some((a) => a.kind === 'records_gap'));
  const ops = f.data.get(`${OPS}/state`)!.value as OpsState;
  assert.equal(ops.gaps.length, 1);
  const n = alerts.length;
  await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff + 30 * 60_000 });
  assert.equal(alerts.filter((a) => a.kind === 'records_gap').length, alerts.slice(0, n).filter((a) => a.kind === 'records_gap').length, 'throttled within the hour');
  // 人工核对后清掉缺口，就能结了
  ops.gaps = [];
  f.data.set(`${OPS}/state`, { value: ops, release_at: HIDDEN_UNTIL });
  const r2 = await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff + 2 * 3_600_000 });
  assert.deepEqual(r2.settled, [{ table: T, day: D }]);
});

test('a table with an unknown time zone is skipped and reported once', async () => {
  const f = fakeEngine();
  f.rec('aaaaaaaa', dayStart, { kind: 'table', name: 'X', tz: 'Mars/Base', created: dayStart }, 'badtable01');
  const alerts: Record<string, unknown>[] = [];
  const opts = { site: SITE, by: 'worker' as const, alert: async (p: Record<string, unknown>) => void alerts.push(p) };
  await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff + 60_000 });
  await runSettlement(engineAdapter(f.call, SITE), { ...opts, now: cutoff + 3 * 3_600_000 });
  assert.equal(alerts.filter((a) => a.kind === 'bad_table').length, 1);
});

test('mcpClient: request shape, JSON result, engine error codes', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const replies = [
    { result: { content: [{ type: 'text', text: '{"value":{"x":1}}' }] } },
    { result: { isError: true, content: [{ type: 'text', text: 'not_found: 没有 pilfer/zz' }] } },
  ];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(replies.shift()), { status: 200 });
  }) as unknown as typeof fetch;
  const call = mcpClient({ engine: 'https://engine.example/', token: 'tok', userAgent: 'pilferparty-settle/test', fetch: fakeFetch });
  const ad = engineAdapter(call, SITE);
  assert.deepEqual(await ad.getData('pilfer', 'k'), { x: 1 });
  assert.equal(await ad.getData('pilfer', 'zz'), null);
  assert.equal(seen[0]!.url, 'https://engine.example/mcp');
  const h = seen[0]!.init.headers as Record<string, string>;
  assert.equal(h.authorization, 'Bearer tok');
  assert.equal(h['user-agent'], 'pilferparty-settle/test');
  const body = JSON.parse(String(seen[0]!.init.body));
  assert.equal(body.method, 'tools/call');
  assert.deepEqual(body.params, { name: 'data_get', arguments: { site: SITE, collection: 'pilfer', key: 'k' } });
  const failing = mcpClient({ engine: 'https://e', token: 't', userAgent: 'u', fetch: (async () => new Response('nope', { status: 502 })) as unknown as typeof fetch });
  await assert.rejects(failing('data_get', {}), (e: unknown) => e instanceof EngineError && e.code === 'http');
});

// ---------- 自动退款：结算前就付了、因为我们这边的原因那一晚没生效的防盗锁 ----------

/** 锁主人 C（会员 MEMBER_C，玩家编号就是会员编号末 8 位） */
const MEMBER_C = 'm_00000000000ccccccc';
const OWNER_C = MEMBER_C.slice(-8);

function lockTable(f: ReturnType<typeof fakeEngine>) {
  f.rec('aaaaaaaa', dayStart + 1000, { kind: 'table', name: 'Jolly Elves', tz: TZ, created: dayStart + 1000 }, T);
  f.seats.set(T, [
    { name: 'Ann', score: (dayStart + 2000 - SEAT_EPOCH) / 1000, player: 'aaaaaaaa' },
    { name: 'Bob', score: (dayStart + 3000 - SEAT_EPOCH) / 1000, player: 'bbbbbbbb' },
    { name: 'Cat', score: (dayStart + 4000 - SEAT_EPOCH) / 1000, player: OWNER_C },
  ]);
  const g = giftInstanceId(T, OWNER_C, 'join');
  return { g, key: `lock:${T}:${D}:${g}` };
}

const run = (f: ReturnType<typeof fakeEngine>, now: number, alerts: Record<string, unknown>[] = []) =>
  runSettlement(engineAdapter(f.call, SITE), { site: SITE, by: 'worker', now, alert: async (p) => void alerts.push(p) });

test('refund: lock paid before the cutoff, but its claim reached us after that night was settled → refunded once, with a note in the next morning report', async () => {
  const f = fakeEngine();
  const { g, key } = lockTable(f);
  f.rec('bbbbbbbb', dayStart + 3_600_000, { kind: 'act', t: T, d: D, a: 'steal', g });
  f.unlocked.set(MEMBER_C, { [key]: { amount: 10, at: cutoff - 60_000 } });
  await run(f, cutoff + 60_000);
  // 锁没生效：B 抢走了
  assert.equal(((f.data.get(`${COLLECTION}/${T}`)!.value as TableState).seats.find((x) => x.gift.id === g)!.entry), 'bbbbbbbb');
  // 付费声明晚到（引擎慢 / 页面重试），结算之后才收进来
  f.rec(OWNER_C, cutoff + 2 * 60_000, { kind: 'paid', key, member: MEMBER_C });
  const r = await run(f, cutoff + 5 * 60_000);
  assert.deepEqual(r.refunded, [{ table: T, key, member: MEMBER_C, credits: 10 }]);
  assert.deepEqual(f.grants, [{ member: MEMBER_C, amount: 10, reason: "Pilfer Party: lock didn't apply on Dec 10 — refunded" }]);
  const ledger = f.data.get(`${OPS}/refunds`)!;
  assert.equal(ledger.release_at, HIDDEN_UNTIL);
  assert.equal((ledger.value as Record<string, { status: string }>)[`${key}|${MEMBER_C}`]!.status, 'done');
  // 重复运行不重复退
  for (let i = 1; i <= 3; i++) await run(f, cutoff + (5 + i * 5) * 60_000);
  assert.equal(f.grants.length, 1);
  // 下一次早报里给本人的说明
  const day2 = '20261211';
  await run(f, dayEnd(TZ, day2) + 60_000);
  const next = f.data.get(`${COLLECTION}/${T}-${day2}`)!.value as TableState;
  assert.deepEqual(next.log.filter((x) => x.kind === 'refund'), [{ kind: 'refund', entry: OWNER_C, item: 'lock', gift: g, day: D, credits: 10 }]);
  const day3 = '20261212';
  await run(f, dayEnd(TZ, day3) + 60_000);
  assert.deepEqual((f.data.get(`${COLLECTION}/${T}-${day3}`)!.value as TableState).log.filter((x) => x.kind === 'refund'), []);
});

test('refund: unlock not found when the night was settled, found later (before the cutoff) → refunded', async () => {
  const f = fakeEngine();
  const { key } = lockTable(f);
  f.rec(OWNER_C, dayStart + 3_600_000, { kind: 'paid', key, member: MEMBER_C });
  await run(f, cutoff + 60_000);
  assert.equal(f.grants.length, 0);
  f.unlocked.set(MEMBER_C, { [key]: { amount: 10, at: cutoff - 3_600_000 } });
  const r = await run(f, cutoff + 2 * 3_600_000);
  assert.equal(r.refunded.length, 1);
  assert.equal(f.grants.length, 1);
});

test('no refund: the user bought the lock after the cutoff', async () => {
  const f = fakeEngine();
  const { key } = lockTable(f);
  f.unlocked.set(MEMBER_C, { [key]: { amount: 10, at: cutoff + 30_000 } });
  await run(f, cutoff + 60_000);
  f.rec(OWNER_C, cutoff + 40_000 + 60_000, { kind: 'paid', key, member: MEMBER_C });
  await run(f, cutoff + 5 * 60_000);
  await run(f, cutoff + 3 * 3_600_000);
  assert.equal(f.grants.length, 0);
});

test('no refund: the lock applied and nobody came to steal', async () => {
  const f = fakeEngine();
  const { key } = lockTable(f);
  f.rec(OWNER_C, dayStart + 3_600_000, { kind: 'paid', key, member: MEMBER_C });
  f.unlocked.set(MEMBER_C, { [key]: { amount: 10, at: dayStart + 3_600_000 } });
  await run(f, cutoff + 60_000);
  await run(f, cutoff + 30 * 3_600_000);
  assert.equal(f.grants.length, 0);
  assert.ok(!f.calls.includes('credits_grant'));
});

test('no refund: the owner unwrapped a new gift that night, so the lock was void by the rules anyway', async () => {
  const f = fakeEngine();
  const { key } = lockTable(f);
  f.rec(OWNER_C, dayStart + 3_600_000, { kind: 'act', t: T, d: D, a: 'open' });
  f.unlocked.set(MEMBER_C, { [key]: { amount: 10, at: dayStart + 3_000_000 } });
  await run(f, cutoff + 60_000);
  f.rec(OWNER_C, cutoff + 2 * 60_000, { kind: 'paid', key, member: MEMBER_C });
  await run(f, cutoff + 5 * 60_000);
  assert.equal(f.grants.length, 0);
});

test('no refund + alert: the payment can never be found (not sure it was paid)', async () => {
  const f = fakeEngine();
  const { key } = lockTable(f);
  f.rec(OWNER_C, dayStart + 3_600_000, { kind: 'paid', key, member: MEMBER_C });
  const alerts: Record<string, unknown>[] = [];
  await run(f, cutoff + 60_000, alerts);
  await run(f, cutoff + 2 * 3_600_000, alerts);
  assert.ok(!alerts.some((a) => a.kind === 'unverified_paid'), 'keeps checking for a while first');
  await run(f, cutoff + 25 * 3_600_000, alerts);
  assert.equal(alerts.filter((a) => a.kind === 'unverified_paid').length, 1);
  await run(f, cutoff + 27 * 3_600_000, alerts);
  assert.equal(alerts.filter((a) => a.kind === 'unverified_paid').length, 1, 'given up, reported once');
  assert.equal(f.grants.length, 0);
});

test('refunds count toward the 45-request budget', async () => {
  const f = fakeEngine();
  lockTable(f);
  await run(f, cutoff + 60_000);
  // 20 个会员各有一笔晚到的锁声明，都该退
  for (let i = 0; i < 20; i++) {
    const m = `m_00000000000${String(i).padStart(7, '0')}`;
    const key = `lock:${T}:${D}:${giftInstanceId(T, m.slice(-8), 'join')}`;
    f.unlocked.set(m, { [key]: { amount: 10, at: cutoff - 1000 } });
    f.rec(m.slice(-8), cutoff + 2 * 60_000 + i, { kind: 'paid', key, member: m });
  }
  let now = cutoff + 5 * 60_000;
  for (let i = 0; i < 10 && f.grants.length < 20; i++) {
    const before = f.calls.length;
    const r = await run(f, now);
    assert.ok(f.calls.length - before + r.alerted.length <= DEFAULT_BUDGET, `run used ${f.calls.length - before}`);
    assert.equal(r.requests, f.calls.length - before + r.alerted.length);
    now += 5 * 60_000;
  }
  assert.equal(f.grants.length, 20);
  assert.equal(new Set(f.grants.map((g) => g.member)).size, 20);
});
