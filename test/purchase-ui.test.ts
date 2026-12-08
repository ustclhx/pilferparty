// 设计师 12-09 看购买流程截图退回的两条：付款成功提示一直挂着、金色礼盒买了看不出来。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const main = readFileSync(join(root, 'web', 'main.ts'), 'utf8');
const css = readFileSync(join(root, 'sites', 'pilferparty.com', 'theme', 'style.css'), 'utf8');

test('付款成功 / 确认中的提示：入座、拆、抢、买装饰任何一个操作后收起', () => {
  const m = /on\('([^']+)', \(\) => hidePayNotes\(\)\)/.exec(main);
  assert.ok(m, 'web/main.ts 的 bind() 里要在操作按钮上调 hidePayNotes()');
  for (const sel of ['[data-join]', '[data-unwrap]', '[data-steal]', '[data-pick]', '[data-extra]'])
    assert.ok(m[1]!.split(',').includes(sel), `${sel} 点了也要收起付款提示：加进 bind() 里 hidePayNotes 那一行`);
  assert.match(main, /\[data-gf-if-paid\],\[data-gf-if-pending\]/, 'hidePayNotes 要把 data-gf-if-paid 和 data-gf-if-pending 都藏起来');
});

test('金色礼盒一眼看得出：整张吊牌金底、金色线框、礼物上有蝴蝶结，浅色深色都有金底色', () => {
  const rule = /\.tag\.gold\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /background:var\(--goldbg\)/, '.tag.gold 整张吊牌用 --goldbg 底色，不要只染名字那一条');
  assert.match(rule, /border-color:var\(--gold\)/, '.tag.gold 的线框换成金色');
  assert.equal((css.match(/--goldbg:#[0-9a-f]{6}/gi) ?? []).length, 2, ':root 和深色模式各定义一个 --goldbg');
  assert.match(main, /\$\{gold \? GOLD_BOW : ''\}/, 'seatHtml 里金色礼盒的吊牌要放 GOLD_BOW 蝴蝶结');
});
