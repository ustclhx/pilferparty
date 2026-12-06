// 平安夜三个奖的名字只写在 web/awards.ts；页面源稿用 %AWARD_*% 占位（设计师 12-04 把「Left with the coal」改名后，内页漏改过一次）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AWARD_NAMES } from '../web/awards.ts';
const gen = join(import.meta.dirname, '../sites/pilferparty.com/gen');
test('页面源稿不写死奖名，也不出现旧奖名', () => {
  for (const f of readdirSync(gen)) {
    const s = readFileSync(join(gen, f), 'utf8');
    for (const name of [...Object.values(AWARD_NAMES), 'Left with the coal'])
      assert.ok(!s.toLowerCase().includes(name.toLowerCase()), `gen/${f} 里写了奖名「${name}」：改成 %AWARD_TOP_THIEF% / %AWARD_MOST_ROBBED% / %AWARD_WORST_GIFT% 占位，奖名在 web/awards.ts`);
  }
});
