// 每桌人数上限：页面（入座按钮）和结算共用，改这里一处就行（主人还没最终定）。
export const SEAT_LIMIT = 8;
export const BIG_SEAT_LIMIT = 20;

/** 这桌最多几个人（big = 买了大桌，结算前已核对付款） */
export const seatLimit = (big: boolean): number => (big ? BIG_SEAT_LIMIT : SEAT_LIMIT);

/** 坐满几个人才开始拆和抢（页面上不到这个数显示等待状态；结算不看这个数） */
export const MIN_PLAYERS = 3;
