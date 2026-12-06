// 打包页面脚本：web/main.ts（连同 game/ 的规则代码、48 个礼物图标）→ sites/pilferparty.com/theme/script.js
// 同时生成页面：gen/home.json → pages/index.md，gen/*.md → pages/*.md（人数占位从 game/limits.ts 填）
// 用法：node scripts/build-web.ts（--check 只核对仓库里的 script.js 和生成的页面是不是最新的，不写文件）
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { exampleFixture } from './example-fixture.ts';
import { AWARD_PLACEHOLDERS } from '../web/awards.ts';
import { BIG_SEAT_LIMIT, CATALOG, MIN_PLAYERS, SEAT_LIMIT } from '../game/index.ts';
import { PACK_KEYS, PRICE_PLACEHOLDERS } from '../web/pricing.ts';

const root = join(import.meta.dirname, '..');
export const OUT = join(root, 'sites/pilferparty.com/theme/script.js');
const ICON_DIR = join(root, 'web/icons');

const icons: Plugin = {
  name: 'icons',
  setup(b) {
    b.onResolve({ filter: /^virtual:icons$/ }, () => ({ path: 'icons', namespace: 'icons' }));
    b.onLoad({ filter: /.*/, namespace: 'icons' }, () => {
      const map: Record<string, string> = {};
      for (const f of readdirSync(ICON_DIR).sort()) if (f.endsWith('.svg')) map[f.slice(0, -4)] = readFileSync(join(ICON_DIR, f), 'utf8').trim();
      return { contents: `export default ${JSON.stringify(map)};`, loader: 'js' };
    });
  },
};

const SITE = join(root, 'sites/pilferparty.com');
export const HOME = join(SITE, 'pages/index.md');

/**
 * 页面源稿里的人数、价格一律写占位，生成时填：人数从 game/limits.ts，价格和防盗锁说明从 web/pricing.ts
 * （主人改人数、改价只改那一处，页面跟着变）。写死的人数、价格由 test/web.test.ts 拦下。
 */
/** 积分包（站点设置 settings.products，服务器为准）：页面源稿用 %PACK_SMALL_*% / %PACK_LARGE_*% 占位，价格只当没加载出来时的后备文字 */
export interface Pack {
  key: string;
  credits: number;
  price: number;
  currency: string;
}
export function packs(): Pack[] {
  const site = JSON.parse(readFileSync(join(SITE, 'site.json'), 'utf8')) as { settings: { products?: Pack[] } };
  const list = site.settings.products ?? [];
  return PACK_KEYS.map((k) => {
    const p = list.find((x) => x.key === k);
    if (!p) throw new Error(`site.json 的 settings.products 里没有积分包 ${k}（web/pricing.ts 的 PACK_KEYS）`);
    return p;
  });
}
const money = (p: Pack) => (p.currency === 'usd' ? `$${(p.price / 100).toFixed(2)}` : `${(p.price / 100).toFixed(2)} ${p.currency.toUpperCase()}`);
function packPlaceholders(): Record<string, string | number> {
  const [small, large] = packs() as [Pack, Pack];
  return {
    PACK_SMALL_KEY: small.key,
    PACK_SMALL_CREDITS: small.credits,
    PACK_SMALL_PRICE: money(small),
    PACK_LARGE_KEY: large.key,
    PACK_LARGE_CREDITS: large.credits,
    PACK_LARGE_PRICE: money(large),
  };
}
export const PLACEHOLDERS: Record<string, string | number> = { MIN_PLAYERS, SEAT_LIMIT, BIG_SEAT_LIMIT, ...PRICE_PLACEHOLDERS, ...AWARD_PLACEHOLDERS, ...packPlaceholders() };
export function fill(text: string, file: string): string {
  return text.replace(/%([A-Z_]+)%/g, (m, k: string) => {
    if (!(k in PLACEHOLDERS)) throw new Error(`${file} 里的 ${m} 不认识：能用的占位是 ${Object.keys(PLACEHOLDERS).map((x) => `%${x}%`).join('、')}`);
    return String(PLACEHOLDERS[k]);
  });
}

/** gen/ 下按占位生成的内页：gen/<名字>.md → pages/<名字>.md */
export const GEN_PAGES = readdirSync(join(SITE, 'gen'))
  .filter((f) => f.endsWith('.md'))
  .sort();
export const genPage = (f: string) => fill(readFileSync(join(SITE, 'gen', f), 'utf8'), `gen/${f}`);
export const genPageOut = (f: string) => join(SITE, 'pages', f);

const icon = (id: string) => readFileSync(join(ICON_DIR, `${id}.svg`), 'utf8').trim();

/** 首页：文案在 gen/home.json，礼物清单和图标从 game/gifts.json、web/icons 拼进去（图标服务器端就内联，不靠脚本） */
export function homePage(): string {
  const src = JSON.parse(fill(readFileSync(join(SITE, 'gen/home.json'), 'utf8'), 'gen/home.json')) as { content: Record<string, unknown> } & Record<string, unknown>;
  const c = src.content;
  const byId = new Map(CATALOG.map((g) => [g.id, g]));
  c.fan = (c.fan as string[]).map((id) => ({ name: byId.get(id)!.name, svg: icon(id) }));
  c.steps = (c.steps as { icon: string }[]).map(({ icon: id, ...s }) => ({ ...s, svg: icon(id) }));
  c.gifts = CATALOG.map((g) => ({ name: g.name, svg: icon(g.id) }));
  return `---\n${JSON.stringify(src, null, 2)}\n---\n`;
}

/** 示例桌的数据（构建时用真实结算代码算好）：web/example.json */
export const EXAMPLE_JSON = join(root, 'web/example.json');
export const exampleJson = () => `${JSON.stringify(exampleFixture())}\n`;

export async function bundle(): Promise<string> {
  const r = await build({
    entryPoints: [join(root, 'web/main.ts')],
    bundle: true,
    format: 'iife',
    target: ['es2019'],
    minify: true,
    legalComments: 'none',
    write: false,
    charset: 'utf8',
    plugins: [icons],
    banner: { js: '/* Pilfer Party: built from web/ and game/ by scripts/build-web.ts. Do not edit by hand. */' },
  });
  return r.outputFiles[0]!.text;
}

if (import.meta.main) {
  const check = process.argv.includes('--check');
  // 示例桌数据要在打包前写好（脚本里 import 它）
  if (check && readFileSync(EXAMPLE_JSON, 'utf8') !== exampleJson()) {
    console.error('web/example.json 不是最新的：运行 npm run build');
    process.exit(1);
  }
  if (!check) writeFileSync(EXAMPLE_JSON, exampleJson());
  const js = await bundle();
  const home = homePage();
  if (process.argv.includes('--check')) {
    const stale = GEN_PAGES.filter((f) => readFileSync(genPageOut(f), 'utf8') !== genPage(f));
    if (readFileSync(OUT, 'utf8') !== js || readFileSync(HOME, 'utf8') !== home || stale.length) {
      console.error('theme/script.js、pages/index.md 或 gen/ 生成的页面不是最新的：运行 npm run build');
      process.exit(1);
    }
    console.log('script.js、index.md 和 gen/ 生成的页面是最新的');
  } else {
    writeFileSync(OUT, js);
    writeFileSync(HOME, home);
    for (const f of GEN_PAGES) writeFileSync(genPageOut(f), genPage(f));
    console.log(`写好 ${OUT}（${(js.length / 1024).toFixed(1)} KB）、${HOME} 和 ${GEN_PAGES.map((f) => `pages/${f}`).join('、')}`);
  }
}
