/**
 * 付费装饰：防盗锁、金色礼盒、大桌。只改外观和人数上限；防盗锁按规则只挡当晚抢它的人。
 * 价格和防盗锁的说明在 web/pricing.ts 一处（定价页、规则页从同一份生成）。
 */
import { BIG_SEAT_LIMIT, SEAT_LIMIT } from '../game/index.ts';
import { BIG_CREDITS, GOLD_CREDITS, LOCK_CREDITS, LOCK_DOES, LOCK_DOESNT, LOCK_VOID } from './pricing.ts';

export { PACK_KEYS } from './pricing.ts';

export type ExtraKind = 'lock' | 'gold' | 'big';

/** 锁着的礼物主人自己点拆时提示的那句 */
export const LOCK_FINE_PRINT = LOCK_VOID;

export const EXTRAS: Record<ExtraKind, { title: string; blurb: string; credits: number; doneLabel: string; confirm: (target: string) => string[]; note: (target: string) => string }> = {
  lock: {
    title: 'Anti-theft lock',
    blurb: 'Blocks steals of your current gift for one night.',
    credits: LOCK_CREDITS,
    doneLabel: 'Locked tonight',
    confirm: (g) => [`Lock ${g} for tonight.`, LOCK_DOES, LOCK_DOESNT, LOCK_VOID],
    note: (g) => `Anti-theft lock: ${g}`,
  },
  gold: {
    title: 'Gold wrap',
    blurb: 'Your gift’s tag turns gold. The rest of the table sees it after tonight’s results. It only changes how it looks.',
    credits: GOLD_CREDITS,
    doneLabel: 'Active',
    confirm: (g) => [`Give ${g} a gold tag for the whole table. It only changes how it looks.`, 'You see it right away. The rest of the table sees it after tonight’s results.'],
    note: (g) => `Gold wrap: ${g}`,
  },
  big: {
    title: 'Big table',
    blurb: `Room for up to ${BIG_SEAT_LIMIT} players instead of ${SEAT_LIMIT}. One purchase per table.`,
    credits: BIG_CREDITS,
    doneLabel: 'Active',
    confirm: (t) => [`Expand ${t} to ${BIG_SEAT_LIMIT} seats. New seats open after tonight’s results.`],
    note: (t) => `Big table: ${t}`,
  },
};
