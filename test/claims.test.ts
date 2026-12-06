// 页面不说「不用花钱 / 没东西可买」（我们卖积分和装饰，技术主管 12-04 退回过），也不碰「真礼物」这条线（主人硬要求第 6 条）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
const root = join(import.meta.dirname, '..');
const walk = (p: string): string[] => (statSync(p).isFile() ? [p] : readdirSync(p).flatMap((n) => walk(join(p, n))));
const BAD = [/nothing to (buy|ship|pay)/i, /no purchases?\b/i, /buy or ship/i, /\breal gifts?\b/i, /gift exchange/i];
test('页面源稿和前端文字里没有「不用花钱」「真礼物」这类说法', () => {
  const hits: string[] = [];
  for (const f of [...walk(join(root, 'sites/pilferparty.com/gen')), ...walk(join(root, 'sites/pilferparty.com/theme')), ...walk(join(root, 'web'))]) {
    if (!/\.(md|html|json|ts)$/.test(f) || f.endsWith('script.js')) continue;
    const s = readFileSync(f, 'utf8');
    for (const re of BAD) { const m = re.exec(s); if (m) hits.push(`${relative(root, f)}：「${m[0]}」`); }
  }
  assert.deepEqual(hits, [], `改写法：我们卖积分和装饰，不能说没东西可买；礼物说成「只在游戏里的玩笑礼物」，不提真礼物和寄送：\n${hits.join('\n')}`);
});
