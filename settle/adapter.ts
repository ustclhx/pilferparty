/**
 * 引擎接口的小适配层：结算只通过这里读写引擎。接口细节没实测过的都集中在这里（见 README「需要实测」）。
 */
import { EngineError, type ToolCall } from './engine.ts';
import type { SeatEntry } from '../game/types.ts';

export const GAME = 'pilfer';
/** play_records list 一次最多 100 条（引擎 records.ts adminRecords：Math.min(100, …)），最新的在前，没有翻页 */
export const RECORDS_LIMIT = 100;
/** 座位排行榜交的分 = 入座时刻相对 2026-12-01 00:00 UTC 的秒数 */
export const SEAT_EPOCH = Date.UTC(2026, 11, 1);

export interface RawRecord {
  id: string;
  created_at: number;
  creator: string;
  hidden?: boolean;
  data: unknown;
}

export interface Adapter {
  /** 这个站 pilfer 游戏最新的访客记录（最多 RECORDS_LIMIT 条，新的在前） */
  latestRecords(): Promise<RawRecord[]>;
  seats(table: string): Promise<SeatEntry[]>;
  getData<T>(collection: string, key: string): Promise<T | null>;
  putData(collection: string, items: { key: string; value: unknown; release_at?: string }[]): Promise<void>;
  /**
   * 一个访客账号解锁过的 key 和付款时刻（credits_history 的 unlocked，每人最近 200 个）。
   * 登录的人玩家编号就是会员编号（引擎 playerlink.ts memberPlayerId），访客记录的 creator 是它的末 8 位，
   * 所以付费声明里带上完整会员编号（页面从 GF.me().member.id 拿），对得上 creator 才去查。
   */
  memberUnlocks(member: string): Promise<Map<string, { at: number; amount: number }>>;
  /** 给会员补发积分（credits_grant，记进他的积分流水；按站点「赠送积分」的过期规则） */
  grantCredits(member: string, amount: number, reason: string): Promise<void>;
  /** 这次运行已经对引擎发了几次请求（Workers 每次运行对外请求有上限） */
  used(): number;
}

export function engineAdapter(call: ToolCall, site: string): Adapter {
  let n = 0;
  const counted = <T>(name: string, args: Record<string, unknown>) => {
    n++;
    return call<T>(name, args);
  };
  return {
    async latestRecords() {
      const r = await counted<{ items?: RawRecord[] }>('play_records', { site, action: 'list', filter: 'all', game: GAME, limit: RECORDS_LIMIT });
      if (!r || !Array.isArray(r.items)) throw new EngineError('shape', 'play_records 返回里没有 items');
      return r.items;
    },
    async seats(table) {
      const r = await counted<{ board?: { entries?: { name?: string; score?: number; player?: string }[] } | null }>('play_report', {
        site,
        game: GAME,
        scope: `k:${table}-seats`,
        limit: 100,
        field_limit: 1,
      });
      if (!r || r.board === undefined) throw new EngineError('shape', 'play_report 返回里没有 board');
      // board 是 null：这个分组还没人交过分（或者引擎没开排行榜）
      return (r.board?.entries ?? [])
        .filter((e) => typeof e.player === 'string' && typeof e.score === 'number')
        .map((e) => ({ entry: e.player!, name: e.name ?? '', joined: SEAT_EPOCH + e.score! * 1000 }));
    },
    async getData<T>(collection: string, key: string) {
      try {
        const r = await counted<{ value?: T }>('data_get', { site, collection, key });
        return (r?.value ?? null) as T | null;
      } catch (e) {
        if (e instanceof EngineError && e.code === 'not_found') return null;
        throw e;
      }
    },
    async putData(collection, items) {
      for (let i = 0; i < items.length; i += 200) await counted('data_put', { site, collection, items: items.slice(i, i + 200) });
    },
    async memberUnlocks(member) {
      const h = await counted<{ unlocked?: Record<string, { amount: number; at: number }> }>('credits_history', { site, member, limit: 1 });
      const out = new Map<string, { at: number; amount: number }>();
      for (const [k, v] of Object.entries(h?.unlocked ?? {})) if (typeof v?.at === 'number') out.set(k, { at: v.at, amount: Number(v.amount) || 0 });
      return out;
    },
    async grantCredits(member, amount, reason) {
      await counted('credits_grant', { site, member, amount, reason: reason.slice(0, 60) });
    },
    used: () => n,
  };
}
