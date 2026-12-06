import type { Gift, Tier } from './types.ts';
import raw from './gifts.json' with { type: 'json' };

export const TIERS: readonly Tier[] = ['cursed', 'meh', 'good', 'great'];

/** 档位从差到好的名次：cursed 0 < meh 1 < good 2 < great 3 */
export const tierRank = (t: Tier): number => TIERS.indexOf(t);

/**
 * 读礼物清单并检查形状。清单的顺序就是抽礼物用的下标：上线后只许在末尾追加、不许删改顺序，
 * 否则所有桌子已经公开的「今日未拆礼物」都会变（结算和页面都按下标抽）。
 */
export function loadCatalog(data: unknown): Gift[] {
  if (!Array.isArray(data) || data.length === 0) throw new Error('礼物清单要是非空数组');
  const seen = new Set<string>();
  return data.map((g, i) => {
    const o = g as Record<string, unknown>;
    for (const k of ['id', 'name', 'line', 'emoji', 'tier'] as const) {
      if (typeof o?.[k] !== 'string' || !(o[k] as string).length) throw new Error(`礼物清单第 ${i} 项缺 ${k}`);
    }
    const id = o.id as string;
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error(`礼物 id「${id}」只能是小写字母、数字和 -`);
    if (seen.has(id)) throw new Error(`礼物 id「${id}」重复`);
    seen.add(id);
    if (!TIERS.includes(o.tier as Tier)) throw new Error(`礼物「${id}」的 tier 要是 great / good / meh / cursed`);
    return { id, name: o.name as string, line: o.line as string, emoji: o.emoji as string, tier: o.tier as Tier };
  });
}

/** 现在用的清单（game/gifts.json，48 件：great / good / meh / cursed 各 12） */
export const CATALOG: readonly Gift[] = Object.freeze(loadCatalog(raw));
