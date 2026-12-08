// 设计师 12-09 看购买流程截图退回的两条：付款成功提示一直挂着、金色礼盒买了看不出来。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { join } from 'node:path';
import { test } from 'node:test';
import { paidKey, seatIsGold } from '../web/model.ts';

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
    querySelectorAll: (sel: string) => [...(sel.includes('[data-gf-if-paid]') ? [paid] : []), ...(sel.includes('[data-gf-if-pending]') ? [pending] : [])],
  };
  runInNewContext(script, { document, window: {}, navigator: {}, location: { pathname: '/extras', search: '' }, console, TextEncoder, URL, URLSearchParams });
  assert.ok(clicks.length, '页面脚本没有在 document 上监听点击：定价页的积分包按钮点了不会收起旧提示');
  const target = { closest: (sel: string) => (sel === '[data-gf-buy]' ? {} : null) };
  for (const f of clicks) f({ target });
  assert.equal(paid.hidden, true, '点了积分包购买按钮，上一次的付款成功提示要收起');
  assert.equal(pending.hidden, false, '「付款确认中」不收：钱还没到');
});
