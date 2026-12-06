/**
 * 付费装饰的价格、防盗锁的说明：只在这一处写（主人 12-06 定价，改这里一处就行）。
 * 页面源稿（gen/*.md）里写占位 %LOCK_CREDITS% 这类，npm run build 从这里填；购买确认（web/extras.ts）直接 import。
 * 积分包的价格和积分数在站点设置里（site.json 的 settings.products，服务器为准），页面上用 data-gf-price 显示，
 * 这里只记两档的 key（测试核对和 site.json 对得上）。
 */
/** 防盗锁（保一晚）、金色礼盒、大桌（一桌一次）各要几个积分 */
export const LOCK_CREDITS = 10;
export const GOLD_CREDITS = 5;
export const BIG_CREDITS = 30;

/** 积分包两档的 key（site.json 的 settings.products） */
export const PACK_KEYS = ['credits-30', 'credits-80'] as const;

/** 防盗锁三句：做什么、不做什么、什么时候作废。定价页、规则页、购买确认都用这三句 */
export const LOCK_DOES = 'Only blocks other people from stealing the one gift you hold, that night. Buy it before midnight in your table’s time zone.';
export const LOCK_DOESNT = 'It doesn’t raise your chance of stealing someone else’s gift, and it doesn’t change the result of any other steal.';
export const LOCK_VOID = 'The lock is void with no refund if that gift leaves you, whether you unwrap a new one to replace it or steal someone else’s and hand yours over.';

/** 页面源稿里能用的价格占位 */
export const PRICE_PLACEHOLDERS: Record<string, string | number> = {
  LOCK_CREDITS,
  GOLD_CREDITS,
  BIG_CREDITS,
  LOCK_DOES,
  LOCK_DOESNT,
  LOCK_VOID,
};
