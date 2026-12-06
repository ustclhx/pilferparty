/**
 * 按种子抽礼物（公开算法，任何人都能自己算出来，故意公开）。
 *
 * 算法 pilfer-v1：
 *   1. 种子文本 s = "pilfer|v1|" + 桌号 + "|" + 玩家编号 + "|" + 盐，盐是 "join"（入座礼物）或桌子当地日期 YYYYMMDD（那天的未拆礼物）
 *   2. h = FNV-1a 32 位（对 s 的 UTF-8 字节：h 从 0x811c9dc5 起，每个字节 h ^= b; h *= 0x01000193，按 32 位无符号）
 *   3. 再过一遍 murmur3 的 fmix32 打散（h ^= h>>>16; h *= 0x85ebca6b; h ^= h>>>13; h *= 0xc2b2ae35; h ^= h>>>16）
 *   4. 下标 = h mod 清单长度，取清单里那一项
 * 只用 TextEncoder 和 Math.imul，浏览器、Cloudflare Workers、Node 都一样。
 */
import type { Gift } from './types.ts';

const encoder = new TextEncoder();

export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (const b of encoder.encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function fmix32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function seedText(tableId: string, entry: string, salt: string): string {
  return `pilfer|v1|${tableId}|${entry}|${salt}`;
}

export function drawIndex(tableId: string, entry: string, salt: string, n: number): number {
  if (!Number.isInteger(n) || n <= 0) throw new Error('清单长度要是正整数');
  return fmix32(fnv1a32(seedText(tableId, entry, salt))) % n;
}

export function drawGift(catalog: readonly Gift[], tableId: string, entry: string, salt: string): Gift {
  return catalog[drawIndex(tableId, entry, salt, catalog.length)]!;
}

/** 入座礼物 */
export const joinGift = (catalog: readonly Gift[], tableId: string, entry: string): Gift => drawGift(catalog, tableId, entry, 'join');

/** 某天这个座位的未拆礼物 */
export const dailyGift = (catalog: readonly Gift[], tableId: string, entry: string, day: string): Gift => drawGift(catalog, tableId, entry, day);

/** 礼物实例号：<桌号>.<开出它的座位 entry>.<YYYYMMDD 或 join> */
export const giftInstanceId = (tableId: string, entry: string, dayOrJoin: string): string => `${tableId}.${entry}.${dayOrJoin}`;
