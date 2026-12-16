// 页面脚本（web/）的检查：规则都来自 game/（不在页面里重写）、打包结果是最新的、页面拼出的局面和结算一致、早报文字。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { CATALOG, addDays, dailyGift, dayEnd, giftInstanceId, joinGift, settle, type ActionRecord, type SeatEntry, type TableState } from '../game/index.ts';
import { SEAT_EPOCH, buildTable, paidKey, parseRoster, rosterChoice, stealable, unwrapped, type BoardRow } from '../web/model.ts';
import { ADJECTIVES, NOUNS, isTableName, tableName } from '../web/names.ts';
import { drawnChains, namer, personalLine, reportLines } from '../web/report.ts';
import { GEN_PAGES, HOME, OUT, PLACEHOLDERS, bundle, genPage, genPageOut, homePage } from '../scripts/build-web.ts';

const root = join(import.meta.dirname, '..');
const webFiles = readdirSync(join(root, 'web')).filter((f) => f.endsWith('.ts'));

test('页面脚本不自己实现抽礼物、日期、结算规则：只从 game/ 引用', () => {
  // 这些是 game/draw.ts、game/dates.ts、game/settle.ts 里的实现细节，出现在 web/ 里就是在页面里另写了一份
  const banned = [/0x811c9dc5/i, /0x01000193/i, /0x85ebca6b/i, /pilfer\|v1/, /Intl\.DateTimeFormat\([^)]*timeZone/, /stoleBefore|winnerOf|handOff/];
  for (const f of webFiles) {
    const src = readFileSync(join(root, 'web', f), 'utf8');
    for (const re of banned) assert.ok(!re.test(src), `web/${f} 里有 ${re}：规则函数请从 ../game/index.ts 引用，不要在页面里重写`);
    for (const m of src.matchAll(/from '(\.\.\/[^']+)'/g)) {
      const p = m[1]!;
      assert.ok(p === '../game/index.ts' || p === '../settle/adapter.ts', `web/${f} 从 ${p} 引用：页面只能用 game/index.ts（和结算同一份）和 settle/adapter.ts 的 SEAT_EPOCH`);
    }
  }
});

test('theme/script.js 和首页 index.md 是用现在的 web/、game/ 打包出来的（改了先 npm run build）', async () => {
  assert.equal(readFileSync(OUT, 'utf8'), await bundle(), 'theme/script.js 不是最新的：运行 npm run build');
  assert.equal(readFileSync(HOME, 'utf8'), homePage(), 'pages/index.md 不是最新的：运行 npm run build');
  for (const f of GEN_PAGES) assert.equal(readFileSync(genPageOut(f), 'utf8'), genPage(f), `pages/${f} 不是用 gen/${f} 生成的最新版：改 gen/${f}，再运行 npm run build（不要直接改 pages/${f}）`);
});

test('桌子和示例首屏先占好座位，显示示例或找不到桌子时都撤掉骨架', () => {
  const script = readFileSync(OUT, 'utf8');
  for (const page of ['table', 'example']) {
    const html = readFileSync(join(root, 'sites/pilferparty.com/theme', page + '.html'), 'utf8');
    assert.match(html, /class="tbl-main is-loading"/, page + ' 首屏主区要保留加载高度');
    assert.match(html, /data-sub>[^<\s]/, page + ' 首屏副标题不能留空');
    const initial = /data-seats>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
    assert.match(initial, /class="tag" aria-hidden="true"/, page + ' 首屏座位网格要有骨架吊牌');

    const classes = new Set(['is-loading']);
    const seats = { innerHTML: initial };
    const panel = { innerHTML: '' };
    const sub = { textContent: '' };
    const elements: Record<string, unknown> = {
      '.tbl-main': { classList: { remove: (name: string) => classes.delete(name) } },
      '[data-panel]': panel, '[data-seats]': seats, '[data-sub]': sub, '[data-h1]': {}, '[data-report]': {}, '[data-extras]': {},
    };
    const table = { getAttribute: () => page, classList: { toggle() {} }, querySelector: (s: string) => elements[s], querySelectorAll: () => [] };
    const document = { addEventListener() {}, querySelector: (s: string) => s === '[data-page]' ? table : null, querySelectorAll: () => [] };
    runInNewContext(script, { document, location: { href: 'https://pilferparty.com/' + (page === 'table' ? 't' : 'example') }, URL, window: {}, navigator: {}, TextEncoder });
    assert.ok(!classes.has('is-loading'), page + ' 写入内容后要去掉加载高度');
    if (page === 'table') {
      assert.match(panel.innerHTML, /Table not found/);
      assert.equal(seats.innerHTML, '');
    } else {
      assert.match(seats.innerHTML, /class="who"/);
      assert.equal(/data-sub>([^<]+)/.exec(html)?.[1], sub.textContent, '示例桌占位副标题要和今天视图一致');
    }
  }
});

/** 一句话里写死了人数（几人开局、每桌几人、大桌几人）：有数字，又说到人 / 座位，或「at least N」「up to N」「N to M」 */
function hardSeatNumbers(text: string): string[] {
  return text
    .replace(/<[^>]*>/g, ' ') // 只看文字，不看标签（h2、data-seats 这类）
    .split(/[.!?\n]/)
    .filter((s) => /\d/.test(s) && (/\b(players?|seats?|seated|people)\b/i.test(s) || /\b(at least|up to)\s+\d/i.test(s) || /\b\d+\s+to\s+\d+\b/.test(s)))
    .map((s) => s.trim());
}

test('人数检查认得出写死的写法', () => {
  for (const s of ['A table needs at least 3 players to start and seats up to 8 (20 with a big table).', '3 to 8 at a table.', 'A big table seats up to 20.', 'Expand X to 20 seats.', 'On Pilfer Party, at least 3 to start.'])
    assert.equal(hardSeatNumbers(s).length, 1, s);
  for (const s of ['A gift stolen 3 times is locked for good.', 'There are 48 gifts.', 'Tables and moves are deleted 120 days after they are made.', 'Start with %MIN_PLAYERS% to %SEAT_LIMIT% players.'])
    assert.equal(hardSeatNumbers(s).length, 0, s);
});

test('页面源稿不写死人数：只能写占位，生成时从 game/limits.ts 填', () => {
  const site = join(root, 'sites/pilferparty.com');
  const generated = new Set(['index.md', ...GEN_PAGES]);
  const files = [
    'sites/pilferparty.com/gen/home.json',
    ...GEN_PAGES.map((f) => `sites/pilferparty.com/gen/${f}`),
    ...readdirSync(join(site, 'pages')).filter((f) => f.endsWith('.md') && !generated.has(f)).map((f) => `sites/pilferparty.com/pages/${f}`),
    ...readdirSync(join(site, 'theme')).filter((f) => f.endsWith('.html')).map((f) => `sites/pilferparty.com/theme/${f}`),
    'web/extras.ts',
  ];
  const marks = Object.keys(PLACEHOLDERS).map((k) => `%${k}%`).join('、');
  for (const f of files) {
    const bad = hardSeatNumbers(readFileSync(join(root, f), 'utf8'));
    assert.deepEqual(bad, [], `${f} 写死了人数：${bad.join(' / ')}。页面源稿写占位 ${marks}（写在 gen/ 下，npm run build 生成到 pages/），脚本里 import game/index.ts 的 MIN_PLAYERS / SEAT_LIMIT / BIG_SEAT_LIMIT；人数要改就改 game/limits.ts`);
  }
});

test('每件礼物都有图标', () => {
  const icons = new Set(readdirSync(join(root, 'web/icons')).map((f) => f.replace(/\.svg$/, '')));
  for (const g of CATALOG) assert.ok(icons.has(g.id), `缺图标 web/icons/${g.id}.svg`);
});

test('桌名只认两张词表拼出来的', () => {
  assert.ok(isTableName(tableName(0, 0)));
  assert.ok(isTableName(tableName(ADJECTIVES.length - 1, NOUNS.length - 1)));
  assert.ok(!isTableName('Sneaky <b>x</b>'));
  assert.ok(!isTableName('Hello world'));
  assert.ok(!isTableName(42));
});

const T = 'abcdefghjk';
const TZ = 'America/New_York';
const D0 = '20261205';
const created = dayEnd(TZ, addDays(D0, -1)) + 60_000;
const secs = (ms: number) => Math.floor((ms - SEAT_EPOCH) / 1000);
const people = [
  { entry: 'aaaa1111', name: 'Ana', at: created + 1000 },
  { entry: 'bbbb2222', name: 'Ben', at: created + 2000 },
  { entry: 'cccc3333', name: 'Cy', at: created + 2000 },
  { entry: 'dddd4444', name: 'Di', at: created + 5000 },
];
const board = (me?: string): BoardRow[] => people.map((p) => ({ name: p.name, score: secs(p.at), ...(p.entry === me ? { me: true } : {}) }));
const roster = people.map((p) => rosterChoice(secs(p.at), p.entry));

test('名册对上座位榜（同一秒入座的按编号排），结算前每人的礼物和今天那件和 game/ 抽的一样', () => {
  const v = buildTable({ table: T, tz: TZ, created, now: created + 3_600_000, state: null, seats: board('cccc3333'), roster, acted: [] });
  assert.equal(v.phase, 'open');
  assert.deepEqual(v.seats.map((s) => s.entry), ['aaaa1111', 'bbbb2222', 'cccc3333', 'dddd4444']);
  for (const s of v.seats) {
    assert.equal(s.gift!.id, giftInstanceId(T, s.entry!, 'join'));
    assert.equal(s.gift!.type, joinGift(CATALOG, T, s.entry!).id);
    assert.equal(s.today, dailyGift(CATALOG, T, s.entry!, D0).id);
  }
  assert.equal(v.me?.entry, 'cccc3333');
  assert.equal(parseRoster(['12-abcd1234', 'bad', '12-0000aaaa']).get(12)!.join(), '0000aaaa,abcd1234');
});

test('页面拼出的局面和夜里结算一致：结算后读回结算结果，礼物实例号能直接当抢的目标', () => {
  const seats: SeatEntry[] = people.map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const pre = buildTable({ table: T, tz: TZ, created, now: created + 3_600_000, state: null, seats: board(), roster, acted: [] });
  const target = pre.seats.find((s) => s.entry === 'bbbb2222')!;
  const at = created + 7_200_000;
  const acts: ActionRecord[] = [
    { id: 'r1', creator: 'aaaa1111', at, d: D0, a: 'steal', g: target.gift!.id },
    { id: 'r2', creator: 'dddd4444', at: at + 1, d: D0, a: 'open' },
  ];
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats, actions: acts, paid: [], catalog: CATALOG });
  // 拆的人当场看到的那件 = 结算给他的那件
  assert.deepEqual(st.seats.find((s) => s.entry === 'dddd4444')!.gift, unwrapped(T, 'dddd4444', D0));
  const next = addDays(D0, 1);
  const v = buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, D0) + 3_600_000, state: st, seats: board(), roster, acted: [] });
  assert.equal(v.phase, 'open');
  assert.equal(v.seats.find((s) => s.entry === 'aaaa1111')!.gift!.id, target.gift!.id);
  for (const s of v.seats) assert.equal(s.today, dailyGift(CATALOG, T, s.entry!, next).id);
  // 过了下一天半夜还没结算：等结算
  assert.equal(buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, next) + 60_000, state: st, seats: board(), roster, acted: [] }).phase, 'counting');
});

// 同一秒入座的 Ben 和 Cy 故意倒着排，名字认错就会对不上
const swapped = (rows: BoardRow[]) => [...rows].sort((x, y) => x.score - y.score || (x.name === 'Cy' ? -1 : 1));
const byName = (name: string) => people.find((p) => p.name === name)!.entry;

test('没答过名册的访客看结算后的桌：同一秒入座的按名字认座位，不重复、人数不翻倍', () => {
  const seats: SeatEntry[] = people.map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats, actions: [], paid: [], catalog: CATALOG });
  const v = buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, D0) + 3_600_000, state: st, seats: swapped(board()), roster: [], acted: [] });
  assert.equal(v.seats.length, 4);
  for (const s of v.seats) {
    assert.equal(s.entry, byName(s.name), `${s.name} 认成了别人的座位`);
    assert.equal(s.gift!.id, st.seats.find((x) => x.entry === s.entry)!.gift.id);
  }
});

test('桌满时同一秒入座、没进结算的人不会顶掉已结算的人，也不会拿到他的礼物', () => {
  const extra = ['e1', 'e2', 'e3', 'e4', 'e5'].map((e, k) => ({ entry: `eeee000${k}`, name: `Extra${e}`, at: created + 10_000 + k * 1000 }));
  const settledPeople = [...people.filter((p) => p.name !== 'Cy'), ...extra];
  assert.equal(settledPeople.length, 8);
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats: settledPeople.map((p) => ({ entry: p.entry, name: p.name, joined: p.at })), actions: [], paid: [], catalog: CATALOG });
  const rows = swapped([...people, ...extra].map((p) => ({ name: p.name, score: secs(p.at) })));
  const v = buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, D0) + 3_600_000, state: st, seats: rows, roster: [], acted: [] });
  assert.equal(v.seats.length, 8);
  assert.ok(!v.seats.some((s) => s.name === 'Cy'), 'Cy 没进结算，桌满时应在候补');
  const ben = v.seats.find((s) => s.name === 'Ben')!;
  assert.equal(ben.entry, 'bbbb2222');
  assert.equal(ben.gift!.id, st.seats.find((x) => x.entry === 'bbbb2222')!.gift.id);
});

test('名册只补到自己那条：本人那行绑本人编号（本人在候补也不会被标成同一秒的别人）', () => {
  const extra = [0, 1, 2, 3, 4].map((k) => ({ entry: `eeee000${k}`, name: `Extra${k}`, at: created + 10_000 + k * 1000 }));
  const settledPeople = [...people.filter((p) => p.name !== 'Cy'), ...extra];
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats: settledPeople.map((p) => ({ entry: p.entry, name: p.name, joined: p.at })), actions: [], paid: [], catalog: CATALOG });
  const cy = people.find((p) => p.name === 'Cy')!;
  // 本人 Cy 和已结算的 Ben 同一秒入座，Ben 排在前面
  const rows = [...people, ...extra].map((p) => ({ name: p.name, score: secs(p.at), ...(p.name === 'Cy' ? { me: true } : {}) }))
    .sort((x, y) => x.score - y.score || (x.name === 'Ben' ? -1 : 1));
  const v = buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, D0) + 3_600_000, state: st, seats: rows, roster: [rosterChoice(secs(cy.at), cy.entry)], me: cy.entry, acted: [] });
  assert.equal(v.me?.entry, 'cccc3333');
  assert.equal(v.me?.name, 'Cy');
  assert.ok(v.overflow.includes(v.me!), '本人没进结算、桌满，应在候补');
  assert.equal(v.seats.find((s) => s.name === 'Ben')!.entry, 'bbbb2222');
});

test('访客看结算后的桌：榜上改了昵称的人不重复，仍是结算里的那件礼物', () => {
  const seats: SeatEntry[] = people.map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats, actions: [], paid: [], catalog: CATALOG });
  const rows = board().map((r) => (r.name === 'Ana' ? { ...r, name: 'Annie' } : r));
  const v = buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, D0) + 3_600_000, state: st, seats: rows, roster: [], acted: [] });
  assert.equal(v.seats.length, 4);
  const ann = v.seats.find((s) => s.entry === 'aaaa1111')!;
  assert.equal(ann.gift!.id, st.seats.find((x) => x.entry === 'aaaa1111')!.gift.id);
});

test('名册只缺同一秒的一个人：名册里有的人照样对上礼物，缺的那个才是未知', () => {
  const at = created + 3000;
  const trio = [
    { entry: 'ffff0001', name: 'Fay', at },
    { entry: 'ffff0002', name: 'Gus', at },
    { entry: 'ffff0003', name: 'Hal', at },
  ];
  const rows = [...people, ...trio].map((p) => ({ name: p.name, score: secs(p.at) }));
  const partial = [...roster, rosterChoice(secs(at), 'ffff0001'), rosterChoice(secs(at), 'ffff0002')];
  const v = buildTable({ table: T, tz: TZ, created, now: created + 3_600_000, state: null, seats: rows, roster: partial, acted: [] });
  assert.equal(v.seats.length, 7);
  const same = v.seats.filter((s) => s.secs === secs(at));
  assert.deepEqual(same.map((s) => [s.name, s.entry]).sort(), [['Fay', 'ffff0001'], ['Gus', 'ffff0002'], ['Hal', null]]);
  for (const s of v.seats.filter((x) => x.entry)) assert.ok(s.gift, `${s.name} 应有礼物`);
});

test('桌满时同一秒的 Ben 进了结算、Cy 在候补，Ben 的榜单行没了：访客看到的是结算里的 Ben，Cy 不会拿着 Ben 的礼物', () => {
  const extra = [0, 1, 2, 3, 4].map((k) => ({ entry: `eeee000${k}`, name: `Extra${k}`, at: created + 10_000 + k * 1000 }));
  const settledPeople = [...people.filter((p) => p.name !== 'Cy'), ...extra];
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats: settledPeople.map((p) => ({ entry: p.entry, name: p.name, joined: p.at })), actions: [], paid: [], catalog: CATALOG });
  const rows = [...people, ...extra].filter((p) => p.name !== 'Ben').map((p) => ({ name: p.name, score: secs(p.at) }));
  const v = buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, D0) + 3_600_000, state: st, seats: rows, roster: [], acted: [] });
  assert.equal(v.seats.length, 8);
  const ben = v.seats.find((s) => s.entry === 'bbbb2222')!;
  assert.equal(ben.name, 'Ben');
  assert.ok(!v.seats.some((s) => s.name === 'Cy'), 'Cy 在候补，不该出现在桌上');
});

test('本人的榜单行被清后重新入座、和别人同一秒，名册只记着旧秒数：仍认出本人，不会让她再入座', () => {
  const seats: SeatEntry[] = people.map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats, actions: [], paid: [], catalog: CATALOG });
  const di = people.find((p) => p.name === 'Di')!;
  // Ana 重新入座，和 Di 同一秒；Di 改了名
  const rows = board().filter((r) => r.name !== 'Ana').map((r) => (r.name === 'Di' ? { ...r, name: 'Dee' } : r));
  rows.push({ name: 'Ana', score: secs(di.at), me: true });
  const ana = people.find((p) => p.name === 'Ana')!;
  const v = buildTable({ table: T, tz: TZ, created, now: dayEnd(TZ, D0) + 3_600_000, state: st, seats: rows, roster: [rosterChoice(secs(ana.at), ana.entry)], me: ana.entry, acted: [] });
  assert.equal(v.me?.entry, 'aaaa1111');
  assert.ok(v.seats.includes(v.me!), '本人应在座');
  assert.equal(v.seats.filter((s) => s.entry === 'aaaa1111').length, 1);
  assert.equal(v.seats.length, 4);
});

test('不到 3 人等人；已出手按座位榜分数认；抢满 3 次的不能点', () => {
  const two = buildTable({ table: T, tz: TZ, created, now: created + 1000, state: null, seats: board().slice(0, 2), roster, acted: [] });
  assert.equal(two.phase, 'waiting');
  const v = buildTable({ table: T, tz: TZ, created, now: created + 3_600_000, state: null, seats: board('aaaa1111'), roster, acted: [{ name: 'Ben', score: secs(people[1]!.at) }] });
  assert.equal(v.movedCount, 1);
  assert.equal(v.seats[1]!.moved, true);
  assert.equal(v.seats[1]!.today, null);
  assert.deepEqual(stealable(v.seats[0]!), { ok: false, why: 'self' });
  const maxed = { ...v.seats[2]!, gift: { ...v.seats[2]!.gift!, steals: 3, locked: true } };
  assert.deepEqual(stealable(maxed), { ok: false, why: 'maxed' });
});

test('付费 key 的写法结算认得：页面买的防盗锁挡住当晚的抢', () => {
  const seats: SeatEntry[] = people.slice(0, 3).map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const gift = giftInstanceId(T, 'bbbb2222', 'join');
  const at = created + 7_200_000;
  const st = settle({
    table: { id: T, tz: TZ },
    day: D0,
    cutoff: dayEnd(TZ, D0),
    prev: null,
    seats,
    actions: [{ id: 'r1', creator: 'aaaa1111', at, d: D0, a: 'steal', g: gift }],
    paid: [{ key: paidKey.lock(T, D0, gift), at: at - 1 }, { key: paidKey.gold(T, gift), at: at - 1 }],
    catalog: CATALOG,
  });
  assert.ok(st.log.some((e) => e.kind === 'steal_failed' && e.reason === 'anti_theft'));
  assert.equal(st.seats.find((s) => s.entry === 'bbbb2222')!.gift.gold, true);
});

test('早报：链头、链中间、链尾（拆了 / 没拆）各自的一句，链画成一行', () => {
  const seats: SeatEntry[] = people.map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const g = (e: string) => giftInstanceId(T, e, 'join');
  const at = created + 7_200_000;
  const run = (tailOpens: boolean): TableState =>
    settle({
      table: { id: T, tz: TZ },
      day: D0,
      cutoff: dayEnd(TZ, D0),
      prev: null,
      seats,
      actions: [
        { id: 'r1', creator: 'aaaa1111', at, d: D0, a: 'steal', g: g('bbbb2222') },
        { id: 'r2', creator: 'bbbb2222', at: at + 1, d: D0, a: 'steal', g: g('cccc3333') },
        { id: 'r3', creator: 'cccc3333', at: at + 2, d: D0, a: 'steal', g: g('dddd4444') },
        ...(tailOpens ? [{ id: 'r4', creator: 'dddd4444', at: at + 3, d: D0, a: 'open' as const }] : []),
      ],
      paid: [],
      catalog: CATALOG,
    });
  const st = run(false);
  const n = namer(st);
  const name = (e: string) => CATALOG.find((x) => x.id === joinGift(CATALOG, T, e).id)!.name;
  assert.equal(drawnChains(st.chains).length, 1);
  assert.deepEqual(st.chains[0]!.players, ['aaaa1111', 'bbbb2222', 'cccc3333', 'dddd4444']);
  assert.equal(personalLine(st, 'aaaa1111', n), `You stole Ben’s ${name('bbbb2222')}.`);
  assert.equal(personalLine(st, 'bbbb2222', n), `You got Cy’s ${name('cccc3333')}. The same night Ana took your old ${name('bbbb2222')}.`);
  assert.equal(personalLine(st, 'dddd4444', n), `Cy stole your ${name('dddd4444')}. Ben took Cy’s own gift the same night, so you got Ana’s: ${name('aaaa1111')}.`);
  const st2 = run(true);
  assert.equal(personalLine(st2, 'dddd4444', namer(st2)), `Cy stole your ${name('dddd4444')}. You unwrapped a new one, so you keep that.`);
  const lines = reportLines(st, n);
  assert.equal(lines.filter((l) => l.stamp === 'STOLEN').length, 3);
  assert.equal(lines.filter((l) => l.stamp === 'NEW').length, 1, '入座合成一条');
});

test('没抢到：写清输给谁、为什么，盖 SO CLOSE；被防盗锁挡下盖 BLOCKED', () => {
  const seats: SeatEntry[] = people.slice(0, 3).map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const gift = giftInstanceId(T, 'cccc3333', 'join');
  const at = created + 7_200_000;
  const st = settle({
    table: { id: T, tz: TZ },
    day: D0,
    cutoff: dayEnd(TZ, D0),
    prev: null,
    seats,
    actions: [
      { id: 'r1', creator: 'aaaa1111', at, d: D0, a: 'steal', g: gift },
      { id: 'r2', creator: 'bbbb2222', at: at + 5, d: D0, a: 'steal', g: gift },
    ],
    paid: [],
    catalog: CATALOG,
  });
  const n = namer(st);
  const miss = reportLines(st, n).find((l) => l.stamp === 'SO CLOSE')!;
  assert.equal(miss.small, 'Ana moved first');
  assert.ok(miss.quip);
  assert.match(personalLine(st, 'bbbb2222', n)!, /Ana moved first\. You keep your gift\./);
});

test('防盗锁「做什么、不做什么、什么时候作废」三句：定价页、规则页、购买确认用的是 web/pricing.ts 同一份', async () => {
  const { LOCK_DOES, LOCK_DOESNT, LOCK_VOID } = await import('../web/pricing.ts');
  const { EXTRAS } = await import('../web/extras.ts');
  const confirm = EXTRAS.lock.confirm('X');
  for (const t of [LOCK_DOES, LOCK_DOESNT, LOCK_VOID]) {
    assert.ok(genPage('extras.md').includes(t), `定价页缺：${t}`);
    assert.ok(genPage('rules.md').includes(t), `规则页缺：${t}`);
    assert.ok(confirm.includes(t), `购买确认缺：${t}`);
  }
});

/** 写死的价格：几个 credits、美元金额 */
const hardPrices = (text: string): string[] => [...text.matchAll(/\b\d+\s+credits?\b|\$\s?\d+(?:\.\d+)?/gi)].map((m) => m[0]);

test('价格检查认得出写死的写法', () => {
  assert.deepEqual(hardPrices('**10 credits.** Blocks… 30 credits: $2.99'), ['10 credits', '30 credits', '$2.99']);
  assert.deepEqual(hardPrices('**%LOCK_CREDITS% credits.** %PACK_SMALL_PRICE%'), []);
});

test('页面源稿和前端不写死价格：只能写占位或 import web/pricing.ts', () => {
  const site = join(root, 'sites/pilferparty.com');
  const generated = new Set(['index.md', ...GEN_PAGES]);
  const files = [
    'sites/pilferparty.com/gen/home.json',
    ...GEN_PAGES.map((f) => `sites/pilferparty.com/gen/${f}`),
    ...readdirSync(join(site, 'pages')).filter((f) => f.endsWith('.md') && !generated.has(f)).map((f) => `sites/pilferparty.com/pages/${f}`),
    ...readdirSync(join(site, 'theme')).filter((f) => f.endsWith('.html')).map((f) => `sites/pilferparty.com/theme/${f}`),
    ...webFiles.filter((f) => f !== 'pricing.ts').map((f) => `web/${f}`),
  ];
  for (const f of files) {
    const bad = hardPrices(readFileSync(join(root, f), 'utf8'));
    assert.deepEqual(bad, [], `${f} 写死了价格：${bad.join(' / ')}。页面源稿写占位（%LOCK_CREDITS% 这类，见 web/pricing.ts 的 PRICE_PLACEHOLDERS），脚本里 import web/pricing.ts；改价只改 web/pricing.ts`);
  }
});

test('退款说明（kind:refund）只在本人视图出现：不进全桌的事件卡片、竖图，也不给别人看', async () => {
  const { refundLines } = await import('../web/report.ts');
  const seats: SeatEntry[] = people.slice(0, 3).map((p) => ({ entry: p.entry, name: p.name, joined: p.at }));
  const st = settle({ table: { id: T, tz: TZ }, day: D0, cutoff: dayEnd(TZ, D0), prev: null, seats, actions: [], paid: [], catalog: CATALOG });
  const gift = st.seats.find((s) => s.entry === 'bbbb2222')!.gift;
  st.log.push({ kind: 'refund', entry: 'bbbb2222', item: 'lock', gift: gift.id, day: D0, credits: 10 });
  const n = namer(st);
  const day = () => 'December 5';
  assert.deepEqual(refundLines(st, 'bbbb2222', n, day), [
    `Sorry, your anti-theft lock on ${n.gift(gift.type)} for December 5 didn’t work because of a bug on our end. We’ve already returned your 10 credits.`,
  ]);
  assert.deepEqual(refundLines(st, 'aaaa1111', n, day), []);
  assert.ok(!reportLines(st, n).some((l) => /lock|credits|Sorry/i.test(`${l.text} ${l.small ?? ''}`)), '退款不能出现在全桌事件卡片（竖图也用这份）里');
  assert.equal(personalLine(st, 'aaaa1111', n), null);
});

test('示例桌 /example：数据是用 game/ 的结算代码算出来的、是最新的，有连环、抢失败、锁死、金色礼盒、平安夜结果；页面不连玩家服务', async () => {
  const { EXAMPLE_JSON, exampleJson } = await import('../scripts/build-web.ts');
  assert.equal(readFileSync(EXAMPLE_JSON, 'utf8'), exampleJson(), 'web/example.json 不是最新的：运行 npm run build');
  const ex = JSON.parse(exampleJson()) as { report: TableState; final: TableState; seats: SeatEntry[]; me: string };
  assert.ok(ex.report.chains.some((c) => c.players.length >= 3), '要有三人以上的连环');
  assert.ok(ex.report.log.some((e) => e.kind === 'steal_failed' && e.reason === 'outbid' && e.thief === ex.me), '「你」要有一次没抢到');
  assert.ok(ex.report.seats.some((s) => s.gift.locked), '要有锁死的礼物');
  assert.ok(ex.report.seats.some((s) => s.gift.gold), '要有金色礼盒');
  assert.ok(ex.final.final && ex.final.awards, '要有平安夜结果');
  assert.ok(ex.seats.some((s) => s.name.length >= 14), '要有长名字');
  const page = readFileSync(join(root, 'sites/pilferparty.com/pages/example.md'), 'utf8');
  assert.match(page, /"noindex": true/);
  assert.doesNotMatch(page, /"play": true/, '示例页不加载玩家服务');
});

test('开卖：积分包两档在站点设置里、定价页能直接买；全站没有「还没开卖」一类的字样', async () => {
  const { packs, genPage: gp } = await import('../scripts/build-web.ts');
  const { PACK_KEYS } = await import('../web/pricing.ts');
  const list = packs();
  assert.deepEqual(list.map((p) => p.key), [...PACK_KEYS]);
  const page = gp('extras.md');
  for (const k of PACK_KEYS) assert.ok(page.includes(`"key": "${k}"`), `定价页缺积分包 ${k}`);
  assert.ok(readFileSync(join(root, 'sites/pilferparty.com/theme/pricing.html'), 'utf8').includes('data-gf-buy="{{ p.key }}"'), '定价页的积分包要有 data-gf-buy 购买按钮');
  const site = join(root, 'sites/pilferparty.com');
  const files = [
    ...readdirSync(join(site, 'gen')).map((f) => `sites/pilferparty.com/gen/${f}`),
    ...readdirSync(join(site, 'pages')).map((f) => `sites/pilferparty.com/pages/${f}`),
    ...readdirSync(join(site, 'theme')).filter((f) => f.endsWith('.html')).map((f) => `sites/pilferparty.com/theme/${f}`),
    ...webFiles.map((f) => `web/${f}`),
  ];
  const bad = /coming soon|opens soon|be able to buy|go(?:es)? on sale|not on sale|suggested price|draft price/i;
  for (const f of files) {
    const m = bad.exec(readFileSync(join(root, f), 'utf8'));
    assert.equal(m, null, `${f} 里还有没开卖时的字样「${m?.[0]}」：已经开卖，去掉`);
  }
});

// 照抄引擎 GeFeiSites/src/core/cloak.ts 的 replaceGfJs + globalLeftovers（2026-12-16 核对）：
// 先把引擎换得掉的写法换成占位，再扫描剩下单独出现的 GF / GFS（前后不是 A-Za-z0-9_$-）。引擎改了这里要跟着改。
const WIN = '(?:window|globalThis|self)';
const NOT_IN_NAME = '(^|[^A-Za-z0-9_$.\\-\\/:@#\'"`])';
const GF_DOT = new RegExp(`${NOT_IN_NAME}(?:(${WIN}\\s*\\??\\.\\s*)(GFS?)(?![A-Za-z0-9_$])|(typeof\\s+)(GFS?)(?![A-Za-z0-9_$])|(GFS?)(?=\\s*\\??\\.\\s*[A-Za-z_$]|\\[))`, 'g');
const GF_BARE = /([(!&|=,\[;{}]|\breturn\b)(\s*)(GFS?)(?=\s*(?:[)&|;,=\]}?]|$))|(\?)(\s*)(GFS?)(?=\s*:)|(:)(\s*)(GFS?)(?=\s*[;)])/gm;
const GF_INDEX = new RegExp(`(${WIN}\\s*(?:\\?\\.)?\\[\\s*)(['"])(GFS?)\\2(\\s*\\])`, 'g');
const GF_IN = new RegExp(`(['"])(GFS?)\\1(\\s+in\\s+${WIN}(?![A-Za-z0-9_$]))`, 'g');

function gfOffenders(js: string): string[] {
  const A = '\u0001';
  const B = '\u0002';
  const to = (n: string) => (n === 'GFS' ? B : A);
  const done = js
    .replace(GF_DOT, (_all, pre: string, win: string | undefined, a: string | undefined, ty: string | undefined, b: string | undefined, c: string | undefined) => `${pre}${win || ty || ''}${to((a || b || c)!)}`)
    .replace(GF_BARE, (_all, ...g: (string | undefined)[]) => {
      const at = g[0] !== undefined ? 0 : g[3] !== undefined ? 3 : 6;
      return `${g[at]}${g[at + 1]}${to(g[at + 2]!)}`;
    })
    .replace(GF_INDEX, (_all, open: string, q: string, n: string, close: string) => `${open}${q}${to(n)}${q}${close}`)
    .replace(GF_IN, (_all, q: string, n: string, rest: string) => `${q}${to(n)}${q}${rest}`);
  const out: string[] = [];
  for (const m of done.matchAll(/(?<![A-Za-z0-9_$-])GFS?(?![A-Za-z0-9_$-])/g)) {
    out.push(done.slice(Math.max(0, m.index - 20), m.index + 20).split(A).join('GF').split(B).join('GFS'));
  }
  return out;
}

test('页面脚本里没有引擎换不到的 GF 写法（站点开了「抹掉引擎特征」）', () => {
  assert.equal(gfOffenders(':self.GF.me()').length, 1);
  assert.equal(gfOffenders(':globalThis.GFS.x').length, 1);
  assert.equal(gfOffenders('a:window.GF.me()').length, 1);
  assert.equal(gfOffenders('x=w.GF.me()').length, 1);
  assert.equal(gfOffenders('window.parent.GF.me()').length, 1);
  assert.equal(gfOffenders('const {GF:api}=window').length, 1);
  assert.deepEqual(gfOffenders('"w.GF-token"'), []);
  assert.deepEqual(gfOffenders('?window.GF.me()'), []);
  assert.deepEqual(gfOffenders('(window.GF$)'), []);
  assert.deepEqual(gfOffenders('const gf=window.GF;a&&window.GF?.login()'), []);
  const script = readFileSync(join(root, 'sites/pilferparty.com/theme/script.js'), 'utf8');
  const bad = gfOffenders(script);
  assert.deepEqual(
    bad,
    [],
    `引擎换不到这处 GF 的名字（冒号等后面紧跟 window.GF、window.parent.GF、w.GF、解构取 GF 等）：先把 window.GF 存进局部变量（const gf = window.GF）再调用，改完 npm run build 重新打包。命中：${bad.join(' | ')}`,
  );
});
