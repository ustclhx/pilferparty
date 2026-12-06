// 别家白象站的站名不能出现在我们的页面和前端文字里（saas总管 12-04 定）。
// 搜索词 white elephant online 只能写成句中小写；play white elephant 任何写法都不许（句首「Play white elephant online…」读起来就是别家站名，技术主管 12-04 退回过）。
// 扫描覆盖页面源稿里的标题、描述（分享描述、推特描述、结构化数据都由描述生成）和站点设置。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
/** 站点源稿（主题、页面、设置、生成页面用的源稿）、前端代码（含竖图文字）、礼物清单 */
const SCAN = ['sites', 'web', 'game/gifts.json'];

function files(p: string): string[] {
  const abs = join(root, p);
  if (statSync(abs).isFile()) return [abs];
  return readdirSync(abs).flatMap((n) => files(join(p, n)));
}

const SEP = String.raw`[\s_\-.]*`;
/** 一律不许出现（任何大小写、连写、带空格 / 短横线 / 点的写法、域名） */
const ALWAYS = [new RegExp(`swaple`, 'i'), new RegExp(`steal${SEP}the${SEP}gift`, 'i')];
/** 只许句中小写 "white elephant online"（单个空格），其余写法（首字母大写、连写、短横线、域名）都算别家站名 */
const WEO = new RegExp(`white${SEP}elephant${SEP}online`, 'gi');
/** play white elephant 任何写法都不许 */
const PWE = new RegExp(`play${SEP}white${SEP}elephant`, 'gi');

export function brandProblems(text: string): string[] {
  const out: string[] = [];
  for (const re of ALWAYS) {
    const m = re.exec(text);
    if (m) out.push(m[0]);
  }
  for (const m of text.matchAll(WEO)) if (m[0] !== 'white elephant online') out.push(m[0]);
  for (const m of text.matchAll(PWE)) out.push(m[0]);
  return out;
}

test('检查本身：别家站名的各种写法都拦得住，句中小写的搜索词放行', () => {
  for (const bad of ['Swaple', 'SWAPLE', 'swaple.com', 'Steal the Gift', 'stealthegift', 'steal-the-gift', 'White Elephant Online', 'White elephant online', 'whiteelephantonline', 'white-elephant-online', 'whiteelephant.online', 'Play White Elephant', 'Play white elephant online with friends', 'you can play white elephant online', 'playwhiteelephant', 'play-white-elephant'])
    assert.ok(brandProblems(`x ${bad} y`).length, `没拦住：${bad}`);
  for (const ok of ['a daily white elephant online with friends', 'Play a white elephant game online', 'white elephant rules', 'steal the mug'])
    assert.deepEqual(brandProblems(ok), [], `误拦：${ok}`);
});

test('站点源稿和前端文字里没有别家站名的写法', () => {
  const hits: string[] = [];
  for (const f of SCAN.flatMap(files)) {
    if (!/\.(md|html|json|ts|js|css)$/.test(f)) continue;
    const text = readFileSync(f, 'utf8');
    for (const h of brandProblems(text)) hits.push(`${relative(root, f)}：「${h}」`);
  }
  assert.deepEqual(hits, [], `这是别家站名，改写法（搜索词只能写成句中小写 white elephant online）：\n${hits.join('\n')}`);
});
