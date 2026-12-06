// Pilfer Party 共用类型：页面（theme/script.js 打包进去）和结算程序用同一份。

export type Tier = 'great' | 'good' | 'meh' | 'cursed';

/** 礼物清单里的一项（清单是 JSON 数组，见 game/gifts.json） */
export interface Gift {
  id: string;
  name: string;
  line: string;
  emoji: string;
  tier: Tier;
}

/** 某人手里的一件礼物（一件「实例」）。实例号 = `<桌号>.<开出它的座位 entry>.<YYYYMMDD 或 join>` */
export interface HeldGift {
  id: string;
  /** 清单里的礼物 id */
  type: string;
  /** 被抢走过几次（一晚被几个人抢只算 1 次） */
  steals: number;
  /** 被抢满 3 次锁死，谁也抢不走 */
  locked: boolean;
  /** 金色礼盒（付费装饰，只改外观） */
  gold: boolean;
}

export interface SeatState {
  /** 玩家编号（排行榜 entry = 访客记录 creator，8 位） */
  entry: string;
  name: string;
  /** 入座时刻（毫秒时间戳） */
  joined: number;
  /** 入座当场就有第一件，之后一人始终恰好一件 */
  gift: HeldGift;
  /** 下一天这个座位的「今日未拆礼物」（清单 id），页面也能自己按同一算法算 */
  todayGift: string;
  /** 到这次结算为止成功抢到几次（冲突规则用：次数少的优先） */
  stole: number;
  /** 到这次结算为止被抢走几次 */
  robbed: number;
}

export type FailReason =
  /** 同一件有别人也抢，别人优先 */
  | 'outbid'
  /** 这件当晚有防盗锁 */
  | 'anti_theft'
  /** 这件已被抢满 3 次锁死 */
  | 'maxed'
  /** 结算前的局面里没有人拿着这件（编号不对、已经不在桌上） */
  | 'gone'
  /** 抢的是自己手里那件 */
  | 'own';

export type GameEvent =
  /** 新入座，拿到入座礼物 */
  | { kind: 'join'; entry: string; gift: string; giftType: string }
  /** 拆了今天自己那件，换掉手里那件。replaced = 被换下、作废的那件（当晚被别人抢走了就是 null，那件归抢的人） */
  | { kind: 'open'; entry: string; gift: string; giftType: string; replaced: string | null }
  /**
   * 抢到了。received = 被抢的人换回的那件（通常是抢的人原来那件；那件当晚也被别人抢走时，是抢的人本该换回的那件）；
   * 被抢的人当晚自己拆了新的（他拿新拆的，换来的那件作废）或自己也抢到了别的（他拿抢到的）时为 null。steals = 这件被抢后的累计次数。
   */
  | { kind: 'steal'; thief: string; victim: string; gift: string; giftType: string; received: string | null; receivedType: string | null; steals: number }
  /**
   * 没抢到，手里那件保留。reason 见 FailReason；outbid 时 winner 是得手的人，why=fewer_steals（他这晚之前抢到的次数比你少）
   * / earlier（次数一样，他先交）/ tiebreak（次数和时间都一样，按玩家编号排）；thiefSteals、winnerSteals 是这晚之前各自抢到的次数。
   */
  | {
      kind: 'steal_failed';
      thief: string;
      gift: string;
      giftType: string | null;
      holder: string | null;
      reason: FailReason;
      winner?: string;
      why?: 'fewer_steals' | 'earlier' | 'tiebreak';
      thiefSteals?: number;
      winnerSteals?: number;
    }
  /** 一件礼物作废：被拆新礼的人换下的旧礼物，或换给了当晚自己拆了新礼的人（他不要了）。不回到桌上 */
  | { kind: 'discarded'; gift: string; giftType: string; from: string }
  /** 这件刚被抢满 3 次，锁死 */
  | { kind: 'maxed'; gift: string; giftType: string; holder: string }
  /** 桌子满了：这个人在排行榜上入座了，但前面已经坐满（普通桌 / 大桌上限见 game/limits.ts），不算入座；每人只记一次 */
  | { kind: 'seat_full'; entry: string; limit: number }
  /**
   * 退款说明（给本人）：他在 day 那晚结算前买好的防盗锁，因为我们这边的原因那晚没生效，花的积分已自动退回。
   * 出现在退款之后的下一次早报里。
   */
  | { kind: 'refund'; entry: string; item: 'lock'; gift: string; day: string; credits: number }
  /** 防盗锁挡住了谁 */
  | { kind: 'lock_blocked'; gift: string; giftType: string; holder: string; thieves: string[] };

/** 一件礼物：实例号 + 清单 id */
export interface GiftRef {
  id: string;
  type: string;
}

/**
 * 当晚的一条抢夺链或圈（页面画「一行箭头」、战报竖图挑最长的一条直接用）。
 * 一件礼物一晚只有一人抢成、每人一晚只出手一次，所以只有链和圈两种形状。
 * - 链：players = [链头, …, 链尾]，players[i] 抢走了 players[i+1] 原来那件 taken[i]（taken 比 players 少一项）；
 *   链头自己没被抢，他原来那件 headGift 顺延到链尾手里（tailOpened：链尾当晚自己拆了新的，headGift 作废）。
 *   只有一次抢（A 抢 B）也是一条两人的链。
 * - 圈：players[i] 抢走了 players[(i+1) % n] 原来那件 taken[i]（taken 和 players 一样长），从玩家编号最小的人开始；
 *   两人互抢就是两人的圈。headGift 为 null、tailOpened 为 false。
 */
export interface StealChain {
  kind: 'chain' | 'cycle';
  players: string[];
  taken: GiftRef[];
  headGift: GiftRef | null;
  tailOpened: boolean;
}

export interface Award {
  /** 并列的都列上；没人符合时为空 */
  entries: string[];
  value: number;
}

export interface Awards {
  /** 头号大盗：整局成功抢到次数最多 */
  topThief: Award;
  /** 被抢最惨：整局被抢次数最多 */
  mostRobbed: Award;
  /** 最后抱着最差礼物的人（档位最低：cursed < meh < good < great） */
  worstGift: Award & { tier: Tier | null; giftTypes: string[] };
}

/** 结算结果：data_put 集合 pilfer 的 `<桌号>`（最新局面）和 `<桌号>-<YYYYMMDD>`（那天的早报，同一形状） */
export interface TableState {
  table: string;
  /** 这次结算的是哪一天（桌子当地日期 YYYYMMDD） */
  day: string;
  /** 平安夜那次结算 = true，之后再也不变 */
  final: boolean;
  /** 买了大桌（只影响外观和人数上限，不影响谁得手） */
  big: boolean;
  seats: SeatState[];
  /** 这一天发生的事（早报） */
  log: GameEvent[];
  /** 这一晚的抢夺链和圈，最长的在前（一样长按第一个玩家编号） */
  chains: StealChain[];
  /** 桌满时没坐进来的人（只用来让 seat_full 每人只记一次） */
  turnedAway: string[];
  /** 最终那次才有 */
  awards: Awards | null;
}

/** 访客记录里的一条行动（play_records 读出来后整理成这个样子） */
export interface ActionRecord {
  /** 记录 id（同一毫秒交两条时排序用） */
  id: string;
  /** 建记录的玩家编号 */
  creator: string;
  /** 建立时间（毫秒） */
  at: number;
  /** 行动写的桌子当地日期 YYYYMMDD */
  d: string;
  a: 'open' | 'steal';
  /** 抢的礼物实例号 */
  g?: string;
}

/** 排行榜 k:<桌号>-seats 里的一个座位 */
export interface SeatEntry {
  entry: string;
  name: string;
  /** 入座时刻（毫秒） */
  joined: number;
}

/** 已核对付过钱的解锁 key 和付款时刻 */
export interface PaidUnlock {
  key: string;
  at: number;
}

export interface SettleInput {
  table: { id: string; tz: string };
  /** 要结算的那天（桌子当地日期 YYYYMMDD） */
  day: string;
  /** 这一天在桌子时区的结束时刻（= 下一天当地 0 点，毫秒）。之后交的行动、买的锁、入的座都不算这一天 */
  cutoff: number;
  /** 上一次结算的结果；第一次结算是 null */
  prev: TableState | null;
  seats: SeatEntry[];
  /** 这一桌的行动记录（哪天的都可以，按 d 和 cutoff 过滤） */
  actions: ActionRecord[];
  /** 已核对的付费解锁（lock: / gold: / big:），只算这一桌的 */
  paid: PaidUnlock[];
  catalog: readonly Gift[];
  /** 要附在这天早报里的说明（自动退款），原样加在 log 末尾 */
  notes?: GameEvent[];
  /** 最终锁定的那天，默认 20261224（平安夜） */
  finalDay?: string;
}
