// 设计师 12-09 看购买流程截图退回的两条：付款成功提示一直挂着、金色礼盒买了看不出来。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { extraOffers, paidKey, seatIsGold } from '../web/model.ts';
import { confirmSpend, offerOpen, offersNow, setAccount } from '../web/buy.ts';
import { dayEnd } from '../game/index.ts';

const root = join(import.meta.dirname, '..');
const main = readFileSync(join(root, 'web', 'main.ts'), 'utf8');
const css = readFileSync(join(root, 'sites', 'pilferparty.com', 'theme', 'style.css'), 'utf8');

test('付款成功的提示：入座、拆、抢、买装饰任何一个操作后收起', () => {
  const m = /on\('([^']+)', \(\) => hidePaidNote\(\)\)/.exec(main);
  assert.ok(m, 'web/main.ts 的 bind() 里要在操作按钮上调 hidePaidNote()');
  for (const sel of ['[data-join]', '[data-unwrap]', '[data-steal]', '[data-pick]', '[data-extra]'])
    assert.ok(m[1]!.split(',').includes(sel), `${sel} 点了也要收起付款提示：加进 bind() 里 hidePaidNote 那一行`);
});

test('金色礼盒一眼看得出：整张吊牌金底、金色线框、礼物上有蝴蝶结，浅色深色都有金底色', () => {
  const rule = /\.tag\.gold\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /background:var\(--goldbg\)/, '.tag.gold 整张吊牌用 --goldbg 底色，不要只染名字那一条');
  assert.match(rule, /border-color:var\(--gold\)/, '.tag.gold 的线框换成金色');
  assert.equal((css.match(/--goldbg:#[0-9a-f]{6}/gi) ?? []).length, 2, ':root 和深色模式各定义一个 --goldbg');
  assert.match(main, /\$\{gold \? GOLD_BOW : ''\}/, 'seatHtml 里金色礼盒的吊牌要放 GOLD_BOW 蝴蝶结');
});

test('金色礼盒谁看得到：买的人当场看到；别人在结算后的局面里看到；别人没结算前看不到', () => {
  const gift = { id: 'tbl.aaaaaaaa.join', type: 'lump-of-coal', steals: 0, locked: false, gold: false };
  const paid = { [paidKey.gold('tbl', gift.id)]: { amount: 5, at: 1 } };
  assert.equal(seatIsGold('tbl', { me: true, gift }, paid), true, '自己付过：当场是金色');
  assert.equal(seatIsGold('tbl', { me: true, gift }, {}), false);
  assert.equal(seatIsGold('tbl', { me: false, gift }, paid), false, '别人的座位不看我的付款记录');
  assert.equal(seatIsGold('tbl', { me: false, gift: { ...gift, gold: true } }, {}), true, '结算后的局面里是金色：大家都看得到');
  assert.equal(seatIsGold('tbl', { me: false, gift: null }, {}), false);
});

test('金色吊牌的样式没被后面的规则盖掉，蝴蝶结不压住礼物图标；淡化的不可抢座位里锁章和原因不跟着变淡', () => {
  const later = css.slice(css.indexOf('.tag.gold{') + 1);
  assert.ok(!/\.tag\.gold(\.[a-z-]+)*\{[^}]*(background|border)/.test(later), '后面又有 .tag.gold 的底色 / 线框规则，会盖掉整张金色吊牌');
  const bow = /\.tag \.bow\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.ok(bow, 'style.css 要有 .tag .bow');
  const margin = /margin:([^;}]*)/.exec(bow)?.[1]?.trim().split(/\s+/) ?? [];
  const bottom = margin.length ? margin[margin.length === 1 ? 0 : 2] ?? margin[0]! : '0';
  assert.ok(!/^-/.test(bottom) && !/margin-bottom:-/.test(bow), '.tag .bow 下边距不能是负的（会压住礼物图标）');
  const dim = [...css.matchAll(/([^{}]*\.tag\.off[^{}]*)\{([^}]*opacity[^}]*)\}/g)].map((m) => m[1]!.trim());
  assert.deepEqual(dim, ['.tag.off .gi-m,.tag.off .gn'], '不可抢的座位只淡化礼物图标和名字：锁章、原因、今天的礼物、次数、状态都保持原色');
});

test('定价页（没有 data-page）点积分包购买按钮：上一次的付款成功提示收起，「付款确认中」留着（跑打包好的页面脚本）', () => {
  const script = readFileSync(join(root, 'sites', 'pilferparty.com', 'theme', 'script.js'), 'utf8');
  const paid = { hidden: false };
  const pending = { hidden: false };
  const clicks: ((e: unknown) => void)[] = [];
  const document = {
    readyState: 'complete',
    addEventListener: (type: string, f: (e: unknown) => void) => void (type === 'click' && clicks.push(f)),
    querySelector: () => null,
    // 只认页面上真有的属性：选择器逐个精确对上才算找到（写错一个字母就找不到）
    querySelectorAll: (sel: string) => sel.split(',').map((x) => x.trim()).flatMap((one) => (one === '[data-gf-if-paid]' ? [paid] : one === '[data-gf-if-pending]' ? [pending] : [])),
  };
  runInNewContext(script, { document, window: {}, navigator: {}, location: { pathname: '/extras', search: '' }, console, TextEncoder, URL, URLSearchParams });
  assert.ok(clicks.length, '页面脚本没有在 document 上监听点击：定价页的积分包按钮点了不会收起旧提示');
  const target = { closest: (sel: string) => (sel === '[data-gf-buy]' ? {} : null) };
  for (const f of clicks) f({ target });
  assert.equal(paid.hidden, true, '点了积分包购买按钮，上一次的付款成功提示要收起');
  assert.equal(pending.hidden, false, '「付款确认中」不收：钱还没到');
});

test('不可抢座位淡化的实际取值：图标和名字 0.55，原因文字墨色', () => {
  assert.match(css, /\.tag\.off \.gi-m,\.tag\.off \.gn\{opacity:\.55\}/);
  assert.match(css, /\.tag \.why\{(?:[^}]*;)?color:var\(--ink\)/, '「Locked for good」用墨色：红字在深色金底上对比度不够');
});

describe('装饰能不能买（按钮、确认框、扣积分共用 extraOffers）', () => {
  const T = 'tbl';
  const gift = { id: 'tbl.aaaaaaaa.join', type: 'lump-of-coal', steals: 0, locked: false, gold: false };
  const me = { entry: 'aaaaaaaa', name: 'A', secs: 1, me: true, gift, today: null, moved: false };
  const view = (phase: 'open' | 'counting' | 'waiting' | 'final', today: string, g = gift) => {
    const m = { ...me, gift: g };
    return { phase, today, me: m, seats: [m], state: null };
  };
  const find = (o: ReturnType<typeof extraOffers>, k: string) => o.find((x) => x.kind === k);

  test('出手阶段：三样都能买，键按今天、这件礼物', () => {
    const o = extraOffers(T, view('open', '20261210'), false, {}, '20261224');
    assert.deepEqual(o.map((x) => [x.kind, x.on]), [['lock', true], ['gold', true], ['big', true]]);
    assert.equal(find(o, 'lock')!.key, paidKey.lock(T, '20261210', gift.id));
  });
  test('结算期间（零点后、这一晚还没结）：金色礼盒、防盗锁不卖，大桌照卖', () => {
    const o = extraOffers(T, view('counting', '20261211'), false, {}, '20261224');
    assert.equal(find(o, 'gold')!.on, false);
    assert.equal(find(o, 'lock')!.on, false);
    assert.equal(find(o, 'big')!.on, true);
  });
  test('跨零点：昨晚打开的确认框里那把锁的键，今天已经不在可买的里面（不扣积分）', () => {
    const oldKey = find(extraOffers(T, view('open', '20261210'), false, {}, '20261224'), 'lock')!.key;
    const now = extraOffers(T, view('open', '20261211'), false, {}, '20261224');
    assert.ok(!now.some((x) => x.key === oldKey && x.on && !x.done));
  });
  test('礼物换了：打开时那件的金色礼盒键不再可买', () => {
    const oldKey = find(extraOffers(T, view('open', '20261210'), false, {}, '20261224'), 'gold')!.key;
    const now = extraOffers(T, view('open', '20261210', { ...gift, id: 'tbl.aaaaaaaa.20261210' }), false, {}, '20261224');
    assert.ok(!now.some((x) => x.key === oldKey));
  });
  test('平安夜截止后、最终结果出来后：什么都不卖', () => {
    assert.deepEqual(extraOffers(T, view('counting', '20261225'), false, {}, '20261224'), []);
    assert.deepEqual(extraOffers(T, view('final', '20261224'), false, {}, '20261224'), []);
  });
  test('已经出过手：今晚的锁不卖；买过的标成已买', () => {
    const k = paidKey.gold(T, gift.id);
    const o = extraOffers(T, view('open', '20261210'), true, { [k]: { amount: 5, at: 1 } }, '20261224');
    assert.equal(find(o, 'lock')!.on, false);
    assert.equal(find(o, 'gold')!.done, true);
  });
});

describe('确认框点确认扣积分：打开时定下的那一个现在还能买才扣（模拟开框、拨钟、刷新、再点确认）', () => {
  const TZ = 'America/Chicago';
  const gift = { id: 'tbl.aaaaaaaa.join', type: 'lump-of-coal', steals: 0, locked: false, gold: false };
  const seat = (g = gift) => ({ entry: 'aaaaaaaa', name: 'A', secs: 1, me: true, gift: g, today: null, moved: false });
  const ctxAt = (phase: 'open' | 'counting', today: string, g = gift) => {
    const me = seat(g);
    return { id: 'tbl', tz: TZ, view: { phase, today, me, seats: [me], state: null }, myMove: null, unlocked: {} as Record<string, unknown> };
  };
  const noon = (day: string) => dayEnd(TZ, day) - 12 * 3_600_000;
  const after = (day: string) => dayEnd(TZ, day) + 60_000;

  async function tryBuy(kind: 'lock' | 'gold' | 'big', open: ReturnType<typeof ctxAt>, openAt: number, later: ReturnType<typeof ctxAt>, confirmAt: number) {
    const key = offersNow(open, openAt).find((o) => o.kind === kind)!.key;
    assert.ok(offerOpen(open, kind, key, openAt), '打开时能买');
    let spends = 0;
    const r = await confirmSpend(later, kind, key, async () => void spends++, confirmAt);
    return { r, spends };
  }

  test('零点前打开锁的确认框，过零点、刷新进了结算再点确认：一分不扣', async () => {
    const { r, spends } = await tryBuy('lock', ctxAt('open', '20261210'), noon('20261210'), ctxAt('counting', '20261211'), after('20261210'));
    assert.equal(r.ok, false);
    assert.equal(spends, 0);
  });
  test('零点前打开、过零点后页面还没重读就点确认：一分不扣', async () => {
    const c = ctxAt('open', '20261210');
    const { r, spends } = await tryBuy('gold', c, noon('20261210'), c, after('20261210'));
    assert.equal(r.ok, false);
    assert.equal(spends, 0);
  });
  test('结算中刷新后，旧的金色礼盒确认框：一分不扣', async () => {
    const { spends } = await tryBuy('gold', ctxAt('open', '20261210'), noon('20261210'), ctxAt('counting', '20261211'), after('20261210'));
    assert.equal(spends, 0);
  });
  test('礼物换了以后，旧的金色礼盒确认框：一分不扣', async () => {
    const { spends } = await tryBuy('gold', ctxAt('open', '20261211'), noon('20261211'), ctxAt('open', '20261211', { ...gift, id: 'tbl.aaaaaaaa.20261211' }), noon('20261211') + 60_000);
    assert.equal(spends, 0);
  });
  test('结算中新开的大桌确认框：照常扣（下一晚生效）', async () => {
    const c = ctxAt('counting', '20261211');
    const { r, spends } = await tryBuy('big', c, after('20261210'), c, after('20261210') + 30_000);
    assert.equal(r.ok, true);
    assert.equal(spends, 1);
  });
  test('白天正常买锁：扣一次', async () => {
    const c = ctxAt('open', '20261210');
    const { spends } = await tryBuy('lock', c, noon('20261210'), c, noon('20261210') + 30_000);
    assert.equal(spends, 1);
  });
});

test('页面确认框扣积分走 confirmSpend（不直接调 GF.credits.spend）', () => {
  const ok = main.slice(main.indexOf("$('[data-ok]', d.el)?.addEventListener"));
  const body = ok.slice(0, ok.indexOf('\n  });'));
  assert.match(body, /confirmSpend\(ctx, kind, key, \(\) => window\.GF!\.credits\.spend\(/, '扣积分要包在 confirmSpend 里，过期就不扣');
  assert.equal((main.match(/credits\.spend\(/g) ?? []).length, 1, '页面里只有确认框这一处扣积分');
});

describe('收款关着（引擎 paused.pay）：不留买不了的入口，打开后自动恢复', () => {
  const TZ = 'America/Chicago';
  const gift = { id: 'tbl.aaaaaaaa.join', type: 'lump-of-coal', steals: 0, locked: false, gold: false };
  const me = { entry: 'aaaaaaaa', name: 'A', secs: 1, me: true, gift, today: null, moved: false };
  const now = dayEnd(TZ, '20261212') - 12 * 3_600_000;
  const ctx = (x: object) => ({ id: 'tbl', tz: TZ, view: { phase: 'open' as const, today: '20261212', me, seats: [me], state: null }, myMove: null, unlocked: {} as Record<string, unknown>, ...x });
  const kinds = (x: object) => offersNow(ctx(x), now).map((o) => o.kind);

  test('没积分：装饰一样都不出；收款开着：三样照常', () => {
    assert.deepEqual(kinds({ payPaused: true, credits: 0 }), []);
    assert.deepEqual(kinds({ payPaused: true, credits: null }), []);
    assert.deepEqual(kinds({ payPaused: false, credits: 0 }), ['lock', 'gold', 'big']);
  });
  test('手里有积分：只出付得起的；已经买过的照样显示', () => {
    assert.deepEqual(kinds({ payPaused: true, credits: 10 }), ['lock', 'gold']);
    assert.deepEqual(kinds({ payPaused: true, credits: 0, unlocked: { [paidKey.gold('tbl', gift.id)]: { amount: 5, at: 1 } } }), ['gold']);
  });
  test('桌子页两处都读收款开关；定价页的说明和登录提示都跟着开关走', () => {
    assert.match(main, /ctx\.payPaused !== false \? '' : ' · <a href="\/extras#packs-h">Buy credits/);
    const html = readFileSync(join(root, 'sites', 'pilferparty.com', 'theme', 'pricing.html'), 'utf8');
    assert.match(html, /data-gf-if-paused="pay" hidden>\{\{ content\.paused_note \}\}/);
    assert.match(html, /data-gf-if-open="pay" hidden><p class="note" data-gf-if-guest/);
    assert.match(html, /data-gf-if-open="pay" hidden><button[^>]*data-gf-buy/, '购买按钮默认藏着，问到收款开着才出来');
    assert.match(html, /<b>\{\{ p\.credits \}\} credits<\/b><span class="pack-price" data-gf-price="\{\{ p\.key \}\}">\{\{ p\.price \}\}<\/span><div data-gf-if-open/, '积分数和价格不跟着藏：收款关着也要看得到卖什么、多少钱');
  });
  test('只有收款开关变、余额没变：也算变了（要重画）；没带开关的状态不改动原来的', () => {
    const c: { credits: number | null; payPaused?: boolean | null } = { credits: 0, payPaused: false };
    assert.equal(setAccount(c, { credits: 0, paused: { pay: true } }), true);
    assert.equal(c.payPaused, true);
    assert.equal(setAccount(c, { credits: 0, paused: { pay: true } }), false);
    assert.equal(setAccount(c, { credits: 0 }), false);
    assert.equal(c.payPaused, true);
    assert.equal(setAccount(c, { credits: 0, paused: { pay: false } }), true);
  });
  test('定价页没问到账号状态（503）：购买按钮藏着、出重试说明；问到了就跟着引擎走（跑打包好的页面脚本）', async () => {
    const script = readFileSync(join(root, 'sites', 'pilferparty.com', 'theme', 'script.js'), 'utf8');
    const open = { hidden: true };
    const unknown = { hidden: true };
    const on: ((e: unknown) => void)[] = [];
    const document = {
      readyState: 'complete',
      addEventListener: (type: string, f: (e: unknown) => void) => void (type === 'gf:me' && on.push(f)),
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel === '[data-gf-if-open="pay"]' ? [open] : sel === '[data-pay-unknown]' ? [unknown] : []),
    };
    runInNewContext(script, { document, window: {}, navigator: {}, location: { pathname: '/extras', search: '' }, console, TextEncoder, URL, URLSearchParams, queueMicrotask });
    assert.ok(on.length, '页面脚本要监听 gf:me');
    const paint = async (detail: object, engineShows: boolean) => {
      for (const f of on) f({ detail });
      open.hidden = !engineShows; // 引擎先发 gf:me，再按状态显隐
      await Promise.resolve();
    };
    await paint({ logged_in: false }, true);
    assert.deepEqual([open.hidden, unknown.hidden], [true, false]);
    await paint({ logged_in: false, paused: { pay: false } }, true);
    assert.deepEqual([open.hidden, unknown.hidden], [false, true]);
    await paint({ logged_in: false, paused: { pay: true } }, false);
    assert.deepEqual([open.hidden, unknown.hidden], [true, true]);
  });
  test('第一次打开就没问到账号状态：座位认得出（排行榜另有本人标记），装饰区也一样都不出', () => {
    const table = main.slice(main.indexOf('async function initTable('), main.indexOf('await refresh(ctx);'));
    assert.match(table, /payPaused: preview\(\) \? false : null/, '桌子页开头是「还没问到」，问到了再改');
    const c = { payPaused: null as boolean | null, credits: null as number | null };
    assert.equal(setAccount(c, {}), false, '引擎问不到时回的状态没有 credits 和 paused：不改动');
    assert.deepEqual(kinds(c), []);
    const gold = { ...me, gift: { ...gift, gold: true } };
    const goldView = { phase: 'open' as const, today: '20261212', me: gold, seats: [gold], state: null };
    assert.deepEqual(kinds({ ...c, view: goldView }), [], '礼物已经是金色的人也不出「Gold wrap · Active」');
    assert.deepEqual(kinds({ payPaused: true, credits: 0, view: goldView }), ['gold'], '问到了：买过的照样显示');
    setAccount(c, { credits: 0, paused: { pay: false } });
    assert.deepEqual(kinds(c), ['lock', 'gold', 'big']);
  });
  test('开确认框前重新问服务器，再验一次还能不能买，然后才开框', () => {
    const body = main.slice(main.indexOf('async function buy('));
    const ask = body.indexOf('window.GF!.refresh()');
    const again = body.indexOf('!offerOpen(ctx, kind, key)', ask);
    assert.ok(ask > 0 && again > ask && body.indexOf('const d = dialog(') > again);
    const unknown = body.indexOf('if (!m?.paused) {');
    assert.ok(unknown > ask && unknown < again && /return;/.test(body.slice(unknown, again)), '没问到账号状态：提示重试，不开购买框');
    const guard = body.indexOf('if (ctx.busy) return;');
    assert.ok(guard > 0 && guard < ask, '等服务器回话时要挡住连点，不然慢网会弹出两个确认框');
  });
});
