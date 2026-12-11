// 买装饰时「这一刻能不能买」：按钮、打开确认框、点确认扣积分三处共用（不碰页面，测试直接跑）。
import { FINAL_DAY, localDay } from '../game/index.ts';
import { EXTRAS } from './extras.ts';
import { extraOffers, type ExtraItemKind, type ExtraOffer, type TableView } from './model.ts';

export interface BuyCtx {
  id: string;
  tz: string;
  view: Pick<TableView, 'phase' | 'today' | 'me' | 'seats' | 'state'> | null;
  myMove: unknown;
  unlocked: Record<string, unknown>;
  /** 收款暂时关着（引擎 GF.me().paused.pay）：买不了积分；null = 还没问到 */
  payPaused?: boolean | null;
  credits?: number | null;
}

/** 这一刻能买的装饰；页面上的局面已经不是今天（过了桌子当地零点还没重读）时一样都不卖 */
export function offersNow(ctx: BuyCtx, now = Date.now()): ExtraOffer[] {
  const v = ctx.view;
  if (!v || localDay(ctx.tz, now) !== v.today) return [];
  // 还没问到账号状态：什么都不出（买过的也等问到了再显示）
  if (ctx.payPaused === null) return [];
  const all = extraOffers(ctx.id, v, !!ctx.myMove, ctx.unlocked, FINAL_DAY);
  // 收款关着时，只留已经买过的和手里积分够付的：不让人点进去才发现没处买积分
  return ctx.payPaused ? all.filter((o) => o.done || (ctx.credits ?? 0) >= EXTRAS[o.kind].credits) : all;
}

/** 这件装饰现在还能按这个键买 */
export function offerOpen(ctx: BuyCtx, kind: ExtraItemKind, key: string, now = Date.now()): boolean {
  return offersNow(ctx, now).some((o) => o.kind === kind && o.key === key && o.on && !o.done);
}

/**
 * 确认框里点「Use N credits」：打开时定下的那一个现在还能买才扣积分（spend），否则返回 'stale'、一分不扣，
 * 页面关掉确认框重新读局面。旧按钮、开着跨过零点的旧确认框都过这一道。
 */
export async function confirmSpend<R>(ctx: BuyCtx, kind: ExtraItemKind, key: string, spend: () => Promise<R>, now = Date.now()): Promise<{ ok: true; result: R } | { ok: false; why: 'stale' }> {
  if (!offerOpen(ctx, kind, key, now)) return { ok: false, why: 'stale' };
  return { ok: true, result: await spend() };
}

/** 把引擎给的账号状态（余额、收款开关）记进来；有一样变了返回 true（页面要重画装饰区） */
export function setAccount(ctx: Pick<BuyCtx, 'credits' | 'payPaused'>, me: { credits?: number; paused?: { pay?: boolean } }): boolean {
  const credits = typeof me.credits === 'number' ? me.credits : ctx.credits;
  const payPaused = me.paused ? !!me.paused.pay : ctx.payPaused;
  const changed = credits !== ctx.credits || payPaused !== ctx.payPaused;
  ctx.credits = credits;
  ctx.payPaused = payPaused;
  return changed;
}
