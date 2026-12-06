/** 平安夜三个奖的名字：桌子页、竖图和页面源稿（%AWARD_*% 占位）都从这里读，改名只改这一处 */
export const AWARD_NAMES = {
  topThief: 'Top thief',
  mostRobbed: 'Most robbed',
  worstGift: 'Stuck with the worst gift',
} as const;
export const AWARD_PLACEHOLDERS = {
  AWARD_TOP_THIEF: AWARD_NAMES.topThief,
  AWARD_MOST_ROBBED: AWARD_NAMES.mostRobbed,
  AWARD_WORST_GIFT: AWARD_NAMES.worstGift,
};
