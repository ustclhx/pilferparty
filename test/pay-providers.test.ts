// 站点设置里没开的收款平台，页面和前端文字里不能再提（主人 12-07 定：先去掉 PayPal，以后解除限制再打开）。
// 要重新打开某个平台：先把它写回 site.json 的 settings.payments，再改文案。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const site = JSON.parse(readFileSync(join(root, 'sites', 'pilferparty.com', 'site.json'), 'utf8'));
const NAMES: Record<string, RegExp> = { stripe: /stripe/i, paypal: /pay\s*pal/i };

function files(p: string): string[] {
  const abs = join(root, p);
  if (statSync(abs).isFile()) return [abs];
  return readdirSync(abs).flatMap((n) => files(join(p, n)));
}

test('收款方式写死在站点设置里（不写就是引擎里配好的平台全开）', () => {
  assert.ok(Array.isArray(site.settings.payments) && site.settings.payments.length, 'site.json 的 settings.payments 要列出开着的收款平台');
});

test('没开的收款平台，页面、主题和前端文字里都不提', () => {
  const off = Object.keys(NAMES).filter((p) => !site.settings.payments.includes(p));
  const bad: string[] = [];
  for (const f of [...files('sites'), ...files('web')]) {
    if (f.endsWith('.json') && f.includes('.sync')) continue;
    const text = readFileSync(f, 'utf8');
    for (const p of off) if (NAMES[p]!.test(text)) bad.push(`${relative(root, f)}：提到了没开的 ${p}`);
  }
  assert.deepEqual(bad, [], '把这些文字改掉，或者先在 site.json 的 settings.payments 里打开这个平台');
});
