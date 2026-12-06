import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATALOG, loadCatalog } from '../game/catalog.ts';
import { addDays, dayEnd, isDay, isValidTimeZone, localDay, midnightPassed } from '../game/dates.ts';
import { dailyGift, drawIndex, fmix32, fnv1a32, giftInstanceId, joinGift, seedText } from '../game/draw.ts';
import raw from '../game/gifts.json' with { type: 'json' };

test('FNV-1a 32 matches the published test vectors', () => {
  assert.equal(fnv1a32(''), 0x811c9dc5);
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a32('foobar'), 0xbf9cf968);
});

test('fmix32 is the murmur3 finalizer (0 stays 0, output is 32-bit unsigned)', () => {
  assert.equal(fmix32(0), 0);
  for (const x of [1, 0xffffffff, 123456789]) {
    const h = fmix32(x);
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff);
  }
});

test('draws are deterministic and depend on table, entry and salt', () => {
  assert.equal(seedText('t1', 'e1', 'join'), 'pilfer|v1|t1|e1|join');
  const a = joinGift(CATALOG, 'abcdefghjk', 'p0000001');
  assert.deepEqual(joinGift(CATALOG, 'abcdefghjk', 'p0000001'), a);
  assert.equal(dailyGift(CATALOG, 'abcdefghjk', 'p0000001', '20261205').id, dailyGift(CATALOG, 'abcdefghjk', 'p0000001', '20261205').id);
  // 不同的种子不会全落在同一件上
  const seen = new Set<string>();
  for (let i = 0; i < 2000; i++) seen.add(dailyGift(CATALOG, 'abcdefghjk', `p${i}`, '20261205').id);
  assert.equal(seen.size, CATALOG.length, 'every gift should be reachable');
  const days = new Set<string>();
  for (let i = 1; i <= 24; i++) days.add(dailyGift(CATALOG, 'abcdefghjk', 'p0000001', `202612${String(i).padStart(2, '0')}`).id);
  assert.ok(days.size > 3);
});

test('draw distribution is roughly uniform', () => {
  const n = CATALOG.length;
  const counts = new Array<number>(n).fill(0);
  const total = 24000;
  for (let i = 0; i < total; i++) counts[drawIndex('tbl', `e${i}`, 'join', n)]!++;
  for (const c of counts) assert.ok(Math.abs(c - total / n) < (total / n) * 0.15, `bucket ${c}`);
});

test('gift instance ids', () => {
  assert.equal(giftInstanceId('abcdefghjk', 'p0000001', '20261205'), 'abcdefghjk.p0000001.20261205');
  assert.equal(giftInstanceId('abcdefghjk', 'p0000001', 'join'), 'abcdefghjk.p0000001.join');
});

test('catalog: 48 gifts, 12 per tier, agreed shape', () => {
  assert.equal(CATALOG.length, 48);
  for (const tier of ['great', 'good', 'meh', 'cursed']) assert.equal(CATALOG.filter((g) => g.tier === tier).length, 12, tier);
  assert.deepEqual(new Set(CATALOG.map((g) => g.tier)), new Set(['great', 'good', 'meh', 'cursed']));
  assert.equal(loadCatalog(raw).length, 48);
  assert.throws(() => loadCatalog([]));
  assert.throws(() => loadCatalog([{ id: 'x', name: 'X', line: 'x', emoji: 'x', tier: 'bad' }]));
  assert.throws(() => loadCatalog([{ id: 'x', name: 'X', line: 'x', emoji: 'x', tier: 'meh' }, { id: 'x', name: 'X', line: 'x', emoji: 'x', tier: 'meh' }]));
});

test('localDay in several time zones', () => {
  const t = Date.UTC(2026, 11, 5, 3, 30); // 12-05 03:30Z
  assert.equal(localDay('UTC', t), '20261205');
  assert.equal(localDay('America/New_York', t), '20261204');
  assert.equal(localDay('Asia/Shanghai', t), '20261205');
  assert.equal(localDay('Pacific/Honolulu', t), '20261204');
  assert.equal(localDay('Pacific/Kiritimati', Date.UTC(2026, 11, 4, 10, 0)), '20261205');
  assert.ok(isValidTimeZone('America/Los_Angeles'));
  assert.ok(!isValidTimeZone('Mars/Olympus'));
  assert.ok(!isValidTimeZone(''));
});

test('day helpers', () => {
  assert.equal(addDays('20261231', 1), '20270101');
  assert.equal(addDays('20261201', -1), '20261130');
  assert.ok(isDay('20261224'));
  assert.ok(!isDay('20261332'));
  assert.ok(!isDay('2026-12-24'));
});

test('dayEnd is local midnight of the next day', () => {
  assert.equal(dayEnd('UTC', '20261204'), Date.UTC(2026, 11, 5));
  assert.equal(dayEnd('America/New_York', '20261204'), Date.UTC(2026, 11, 5, 5));
  assert.equal(dayEnd('Asia/Shanghai', '20261204'), Date.UTC(2026, 11, 4, 16));
  assert.equal(dayEnd('Asia/Kathmandu', '20261204'), Date.UTC(2026, 11, 4, 18, 15));
  assert.equal(dayEnd('Pacific/Kiritimati', '20261224'), Date.UTC(2026, 11, 24, 10));
  // 智利 2026-09-06 夏令时从 00:00 直接跳到 01:00：那一天从当地 01:00（04:00Z）开始
  assert.equal(dayEnd('America/Santiago', '20260905'), Date.UTC(2026, 8, 6, 4));
});

test('midnightPassed', () => {
  const end = dayEnd('America/Los_Angeles', '20261210');
  assert.equal(midnightPassed('America/Los_Angeles', '20261210', end - 1), false);
  assert.equal(midnightPassed('America/Los_Angeles', '20261210', end), true);
});
