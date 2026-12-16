/**
 * Pilfer Party 页面脚本（打包成 theme/script.js）。规则、抽礼物、日期全部来自 game/（和夜里结算同一份代码）。
 * 用到的引擎接口：GFS（玩家服务：访客记录、排行榜、选择统计、存档、公共存储）、GF（访客账号、积分）。
 */
import { CATALOG, FINAL_DAY, MAX_STEALS, MIN_PLAYERS, addDays, dayEnd, isValidTimeZone, localDay, type Gift, type TableState } from '../game/index.ts';
import { EXAMPLE } from './example.ts';
import { iconSvg } from './icons.ts';
import { ADJECTIVES, NOUNS, isTableName, randomPick, tableName } from './names.ts';
import { confirmSpend, offerOpen, offersNow, setAccount } from './buy.ts';
import { buildTable, daysBetween, paidKey, rosterChoice, seatIsGold, seatSecs, stealable, unwrapped, type BoardRow, type SeatView, type TableView } from './model.ts';
import { ARROW_LEGEND, awardLines, chainCaption, chainLabel, refundLines, drawnChains, namer, personalLine, reportLines, type Line, type Names } from './report.ts';
import { canShareFiles, drawFinal, drawGiftCard, drawReport, shareCanvas } from './share.ts';
import { EXTRAS, LOCK_FINE_PRINT, PACK_KEYS, type ExtraKind } from './extras.ts';

// ---------- 引擎接口 ----------
interface GfsError extends Error {
  code?: string;
  queued?: boolean;
}
interface Board {
  entries: BoardRow[];
  me: { rank: number; score: number } | null;
  players: number;
}
interface TallyField {
  total: number;
  counts: Record<string, number>;
  mine?: string | null;
  counted?: boolean;
}
interface Gfs {
  me(): Promise<{ name: string; default_name: string; member: boolean }>;
  setName(n: string): Promise<{ name: string }>;
  load(g: string): Promise<unknown>;
  save(g: string, v: unknown): Promise<unknown>;
  score(g: string, s: number, scope: string): Promise<{ best: number }>;
  boards(g: string, scopes: string[], limit: number): Promise<Board[]>;
  pick(g: string, scope: string, field: string, choice: string): Promise<TallyField>;
  tally(g: string, scope: string): Promise<{ fields: Record<string, TallyField> }>;
  data(c: string, k: string): Promise<unknown>;
  rec: {
    create(g: string, data: unknown): Promise<{ id: string }>;
    get(g: string, id: string): Promise<{ id: string; data: Record<string, unknown>; created_at: number }>;
  };
}
interface GfMe {
  logged_in: boolean;
  off?: boolean;
  member?: { id: string; name?: string };
  credits?: number;
  /** 站长暂时关了哪样（pay = 收款） */
  paused?: { ai?: boolean; pay?: boolean };
}
interface Gf {
  me(): Promise<GfMe>;
  login(): void;
  refresh?(): Promise<GfMe>;
  credits: { spend(key: string, amount: number, note?: string): Promise<{ already: boolean; credits?: number }>; unlocked(keys: string[]): Promise<Record<string, { amount: number; at: number }>> };
  pay?: { products(): Promise<{ key: string; credits: number; price_text: string }[]>; buy(key: string): Promise<unknown> };
}
declare global {
  interface Window {
    GFS?: Gfs;
    GF?: Gf;
    GF_PREVIEW?: unknown;
  }
}

const GAME = 'pilfer';
/** 没问到账号状态时，桌子页的提示（定价页的那句是 gen/extras.md 的 retry_note） */
const PAY_UNKNOWN = 'Couldn’t check your credits. Check your connection and try again.';
const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const giftById = new Map<string, Gift>(CATALOG.map((g) => [g.id, g]));
const giftName = (t: string | null | undefined) => (t && giftById.get(t)?.name) || 'Mystery gift';
const preview = () => !!window.GF_PREVIEW;
/** 桌子链接：按当前页面的位置拼（/new、/t 在同一层），线上是 https://pilferparty.com/t?r=…，预览里落在预览路径下 */
const tableUrl = (id: string) => new URL(`t?r=${encodeURIComponent(id)}`, location.href).href;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function gfs(): Gfs {
  if (!window.GFS) throw Object.assign(new Error('Game service not loaded'), { code: 'no_sdk' });
  return window.GFS;
}

function errText(e: unknown): string {
  const x = e as GfsError;
  if (x?.queued) return 'Saved on this device. We’ll send it when you’re back online.';
  switch (x?.code) {
    case 'login_required':
      return 'Sign in first.';
    case 'limit':
    case 'slow_down':
      return 'Too many tries. Wait a minute and try again.';
    case 'busy':
    case 'server_error':
      return 'Busy right now. Try again in a moment.';
    case 'not_enough_credits':
      return 'Not enough credits. Buy more on the Extras page.';
    case 'spend_off':
      return 'Extras aren’t available yet.';
    case 'bad_name':
      return 'Pick another name (1-20 characters, no links).';
    default:
      return 'Something went wrong. Try again.';
  }
}

// ---------- 我是谁 ----------
interface Me {
  /** 能行动（登录了；预览里用匿名玩家模拟） */
  canPlay: boolean;
  /** 玩家编号（= 结算里的 entry） */
  entry: string | null;
  member: string | null;
  suggest: string;
}

interface Save {
  v: 1;
  /** 预览里模拟登录用的玩家编号（线上不用） */
  pe?: string;
  moves: Record<string, { a: 'open' | 'steal'; g?: string; gt?: string }>;
  claimed?: string[];
}

let saveCache: Save | null = null;
async function loadSave(): Promise<Save> {
  if (saveCache) return saveCache;
  let v: unknown = null;
  try {
    v = await gfs().load(GAME);
  } catch {
    v = null;
  }
  const s = v && typeof v === 'object' && (v as Save).v === 1 ? (v as Save) : { v: 1 as const, moves: {} };
  s.moves ??= {};
  saveCache = s;
  return s;
}
async function writeSave(s: Save) {
  // 只留最近 60 条行动（存档 16KB 以内）
  const keys = Object.keys(s.moves).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete s.moves[k];
  saveCache = s;
  try {
    await gfs().save(GAME, s);
  } catch {
    /* 存档排队了或失败：不影响这次行动 */
  }
}

async function whoAmI(): Promise<Me> {
  let me: GfMe = { logged_in: false };
  try {
    if (window.GF) me = await window.GF.me();
  } catch {
    me = { logged_in: false };
  }
  let p: { name: string; default_name: string } = { name: '', default_name: '' };
  try {
    p = await gfs().me();
  } catch {
    /* 昵称拿不到就空着 */
  }
  const first = (me.member?.name || '').trim().split(/\s+/)[0] || '';
  const suggest = (p.name || first || '').slice(0, 20);
  if (me.logged_in && me.member?.id) {
    // 登录的人：玩家编号 = 会员编号，访客记录的建立者 / 排行榜编号是它的末 8 位（引擎 playerlink.ts、records.ts）
    return { canPlay: true, entry: me.member.id.slice(-8), member: me.member.id, suggest };
  }
  if (preview()) {
    // 预览里登录不能用：用存档里一个随机编号模拟这个玩家（只为了在预览里走通页面，结算认不出它）
    const s = await loadSave();
    if (!s.pe) {
      s.pe = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
      await writeSave(s);
    }
    return { canPlay: true, entry: s.pe, member: null, suggest };
  }
  return { canPlay: false, entry: null, member: null, suggest };
}

// ---------- 小组件 ----------
function giftIcon(type: string | null | undefined, cls = 'gi'): string {
  return `<span class="${cls}" aria-hidden="true">${iconSvg(type)}</span>`;
}

function dialog(html: string): { el: HTMLDialogElement; close: () => void } {
  const el = document.createElement('dialog');
  el.className = 'dlg';
  el.innerHTML = html;
  document.body.appendChild(el);
  const close = () => {
    el.close();
    el.remove();
  };
  el.addEventListener('click', (e) => {
    if (e.target === el || (e.target as HTMLElement).closest('[data-close]')) close();
  });
  el.addEventListener('cancel', () => el.remove());
  el.showModal();
  return { el, close };
}

const shareLabel = () => (canShareFiles() ? 'Share' : 'Download');

async function shareImage(make: () => Promise<HTMLCanvasElement>, filename: string, text: string, btn: HTMLButtonElement | null) {
  const old = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Creating image…';
  }
  try {
    const cv = await make();
    await shareCanvas(cv, filename, text);
  } catch {
    if (btn) btn.textContent = 'Try again';
    await wait(1500);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old ?? shareLabel();
    }
  }
}

/** 入座 / 拆礼物后弹出竖图预览，能分享或下载 */
async function showGiftCard(o: { kind: 'seat' | 'unwrap'; name: string; gift: string; top: string }) {
  const title = o.kind === 'seat' ? 'You took a seat' : 'You unwrapped';
  const d = dialog(`<div class="dlg-in"><h2 class="d">${esc(title)}</h2><div class="dlg-gift">${giftIcon(o.gift, 'gi gi-xl')}<p class="gn">${esc(giftName(o.gift))}</p></div><p class="note">${esc(giftById.get(o.gift)?.line ?? '')}</p><div class="row2"><button class="btn red" data-share>${shareLabel()}</button><button class="btn plain" data-close>Close</button></div></div>`);
  const b = $<HTMLButtonElement>('[data-share]', d.el);
  b?.addEventListener('click', () =>
    shareImage(() => drawGiftCard({ kind: o.kind, name: o.name, gift: o.gift, giftName: giftName(o.gift), top: o.top }), `pilfer-${o.kind}.png`, o.kind === 'seat' ? 'I took a seat at Pilfer Party' : `I unwrapped ${giftName(o.gift)}`, b)
  );
}

// ---------- 首页之外：开桌 ----------
function initNew(root: HTMLElement) {
  const a = $<HTMLSelectElement>('[data-adj]', root)!;
  const n = $<HTMLSelectElement>('[data-noun]', root)!;
  const out = $('[data-name]', root)!;
  const tzEl = $('[data-tz]', root)!;
  const go = $<HTMLButtonElement>('[data-create]', root)!;
  const msg = $('[data-msg]', root)!;
  a.innerHTML = ADJECTIVES.map((w, i) => `<option value="${i}">${esc(w)}</option>`).join('');
  n.innerHTML = NOUNS.map((w, i) => `<option value="${i}">${esc(w)}</option>`).join('');
  const roll = () => {
    const [x, y] = randomPick();
    a.value = String(x);
    n.value = String(y);
    show();
  };
  const show = () => (out.textContent = tableName(+a.value, +n.value));
  a.addEventListener('change', show);
  n.addEventListener('change', show);
  $('[data-shuffle]', root)?.addEventListener('click', roll);
  roll();
  let tz = 'UTC';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    tz = 'UTC';
  }
  if (!isValidTimeZone(tz)) tz = 'UTC';
  tzEl.textContent = tz.replace(/_/g, ' ');
  if (localDay(tz, Date.now()) >= FINAL_DAY) {
    go.disabled = true;
    msg.textContent = 'This season is over. See you next December.';
    return;
  }
  void whoAmI().then((me) => {
    if (!me.canPlay) {
      go.hidden = true;
      $('[data-signin]', root)?.removeAttribute('hidden');
    }
  });
  go.addEventListener('click', async () => {
    go.disabled = true;
    msg.textContent = 'Setting the table…';
    try {
      const r = await gfs().rec.create(GAME, { kind: 'table', name: tableName(+a.value, +n.value), tz, created: Date.now() });
      location.href = tableUrl(r.id) + '&join=1';
    } catch (e) {
      msg.textContent = errText(e);
      go.disabled = false;
    }
  });
}

// ---------- 桌子页 ----------
interface Ctx {
  root: HTMLElement;
  id: string;
  name: string;
  tz: string;
  created: number;
  me: Me;
  view: TableView | null;
  names: Names;
  myMove: { a: 'open' | 'steal'; g?: string; gt?: string } | null;
  mode: 'idle' | 'steal' | 'confirm-steal' | 'confirm-unwrap';
  target: SeatView | null;
  unlocked: Record<string, { amount: number; at: number }>;
  report: TableState | null;
  busy: boolean;
  /** 登录的人的积分余额（没登录 / 预览里是 null） */
  credits: number | null;
  /** 收款暂时关着：不出买积分的入口，装饰只留买过的和积分够付的；null = 还没问到，装饰区不出 */
  payPaused?: boolean | null;
  /** 只读示例桌 /example：数据是构建时算好的，不读写玩家服务 */
  example?: 'today' | 'report' | 'final';
}

const seatsScope = (id: string) => `k:${id}-seats`;
const dayScope = (id: string, d: string) => `k:${id}-${d}`;
const actedScope = (id: string, d: string) => `k:${id}-${d}-acted`;
const moveKey = (id: string, d: string) => `${id}-${d}`;

function prettyDay(d: string): string {
  const dt = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)));
  return dt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
}

async function initTable(root: HTMLElement) {
  const params = new URL(location.href).searchParams;
  const id = (params.get('r') || '').toLowerCase();
  if (!/^[a-z0-9]{4,24}$/.test(id)) {
    return notFound(root);
  }
  // 刚建好的桌子马上打开，别的机房可能还读不到：没找到时隔一会儿再试几次
  let rec: Awaited<ReturnType<Gfs['rec']['get']>> | null = null;
  for (let i = 0; i < 4 && !rec; i++) {
    try {
      rec = await gfs().rec.get(GAME, id);
    } catch {
      if (i < 3) await wait(1200 * (i + 1));
    }
  }
  if (!rec) {
    return notFound(root);
  }
  const data = rec.data ?? {};
  if (data.kind !== 'table') {
    return notFound(root);
  }
  const tz = typeof data.tz === 'string' && isValidTimeZone(data.tz) ? data.tz : 'UTC';
  const created = typeof data.created === 'number' && data.created > 0 ? Math.min(data.created, rec.created_at || data.created) : rec.created_at;
  const ctx: Ctx = {
    root,
    id,
    name: isTableName(data.name) ? data.name : 'Pilfer table',
    tz,
    created,
    me: await whoAmI(),
    view: null,
    names: namer(null),
    myMove: null,
    mode: 'idle',
    target: null,
    unlocked: {},
    report: null,
    busy: false,
    credits: null,
    // null = 还没问到：第一次打开就碰上服务器出错，整个装饰区不出（预览里没有账号，照常显示）
    payPaused: preview() ? false : null,
  };
  // 积分或收款开关变了（买完回来、花了积分、登录、站长开关收款）：引擎发 gf:me，跟着更新
  document.addEventListener('gf:me', (e) => {
    const me = (e as CustomEvent<GfMe>).detail;
    if (me && setAccount(ctx, me) && ctx.view && !ctx.busy && ctx.mode === 'idle') render(ctx);
  });
  await refresh(ctx);
  if (params.get('join') === '1' && !ctx.view?.me) $<HTMLInputElement>('[data-seat-name]', root)?.focus();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !ctx.busy && ctx.mode === 'idle') void refresh(ctx);
  });
  setInterval(() => {
    if (!document.hidden && !ctx.busy && ctx.mode === 'idle') void refresh(ctx);
  }, 90_000);
}

function setTableContent(root: HTMLElement, panel: string, seats: string) {
  $('[data-panel]', root)!.innerHTML = panel;
  $('[data-seats]', root)!.innerHTML = seats;
  $('.tbl-main', root)!.classList.remove('is-loading');
}

function tableError(root: HTMLElement, html: string) {
  setTableContent(root, html, '');
  $('[data-sub]', root)!.textContent = '';
  root.querySelectorAll<HTMLElement>('[aria-labelledby="table-h"], .tbl-foot').forEach((el) => (el.hidden = true));
}

function notFound(root: HTMLElement) {
  tableError(root, `<h2 class="d">Table not found</h2><p class="note">Check the link, or start a new table.</p><a class="btn red" href="/new">Start a table</a>`);
}

async function readState(key: string): Promise<TableState | null> {
  try {
    const v = (await gfs().data('pilfer', key)) as TableState;
    return v && Array.isArray(v.seats) ? v : null;
  } catch {
    return null;
  }
}

async function refresh(ctx: Ctx) {
  if (ctx.example) return exampleRefresh(ctx);
  const now = Date.now();
  const today = localDay(ctx.tz, now);
  const g = gfs();
  const reportDay = new URL(location.href).searchParams.get('d');
  const [state, boards, roster, mine, save] = await Promise.all([
    readState(ctx.id),
    g.boards(GAME, [seatsScope(ctx.id), actedScope(ctx.id, today)], 100).catch(() => null),
    g.tally(GAME, seatsScope(ctx.id)).catch(() => null),
    g.tally(GAME, dayScope(ctx.id, today)).catch(() => null),
    loadSave(),
  ]);
  const seatsBoard = boards?.[0] ?? { entries: [], me: null, players: 0 };
  const actedBoard = boards?.[1] ?? { entries: [], me: null, players: 0 };
  const rosterField = roster?.fields?.roster;
  const choices = new Set(Object.keys(rosterField?.counts ?? {}));
  // 自己在座位榜上、名册里却没有（上次写名册失败）：补交一次
  if (seatsBoard.me && ctx.me.entry && !rosterField?.mine) {
    const c = rosterChoice(seatsBoard.me.score, ctx.me.entry);
    choices.add(c);
    g.pick(GAME, seatsScope(ctx.id), 'roster', c).catch(() => {});
  } else if (rosterField?.mine) choices.add(rosterField.mine);
  const view = buildTable({ table: ctx.id, tz: ctx.tz, created: ctx.created, now, state, seats: seatsBoard.entries, roster: choices, me: ctx.me.entry, acted: actedBoard.entries });
  // 自己今天出手了没有：选择统计（服务器原子去重）为准，存档里有这一步的内容
  const mv = save.moves[moveKey(ctx.id, today)] ?? null;
  const movedByTally = mine?.fields?.act?.mine === 'done';
  ctx.myMove = view.phase === 'open' && (movedByTally || mv) ? (mv ?? { a: 'steal' }) : null;
  if (view.me && ctx.myMove && view.phase === 'open') {
    view.me.moved = true;
    view.me.today = null;
    if (ctx.myMove.a === 'open' && view.me.entry) view.me.gift = unwrapped(ctx.id, view.me.entry, today);
  }
  view.movedCount = view.seats.filter((s) => s.moved).length;
  ctx.view = view;
  ctx.names = namer(state, Object.fromEntries(view.seats.filter((s) => s.entry).map((s) => [s.entry!, s.name])));
  ctx.report = reportDay && reportDay !== state?.day && /^\d{8}$/.test(reportDay) ? await readState(`${ctx.id}-${reportDay}`) : state;
  const gf = ctx.me.member && window.GF;
  if (gf) {
    try {
      // GF.me() 整页只问一次服务器；再次刷新要重新问，余额和收款开关才是现在的
      // 先存进局部变量：引擎输出时只换得到前面不是冒号的 window.GF，三元里冒号后面的换不到
      setAccount(ctx, await (ctx.credits !== null && gf.refresh ? gf.refresh() : gf.me()));
    } catch {
      /* 余额拿不到就不显示 */
    }
  }
  if (ctx.me.member && window.GF && view.me?.gift) {
    const keys = [paidKey.lock(ctx.id, today, view.me.gift.id), paidKey.gold(ctx.id, view.me.gift.id), paidKey.big(ctx.id)];
    try {
      ctx.unlocked = await window.GF.credits.unlocked(keys);
      await claimPaid(ctx, Object.keys(ctx.unlocked));
    } catch {
      ctx.unlocked = {};
    }
  }
  render(ctx);
}

/** 付过钱的解锁还没建付费声明的：补一条（结算靠它找到付款人） */
async function claimPaid(ctx: Ctx, keys: string[]) {
  const s = await loadSave();
  const todo = keys.filter((k) => !(s.claimed ?? []).includes(k));
  if (!todo.length || !ctx.me.member) return;
  for (const key of todo) {
    try {
      await gfs().rec.create(GAME, { kind: 'paid', key, member: ctx.me.member });
      s.claimed = [...(s.claimed ?? []), key].slice(-100);
    } catch (e) {
      if ((e as GfsError).queued) s.claimed = [...(s.claimed ?? []), key].slice(-100);
    }
  }
  await writeSave(s);
}

function render(ctx: Ctx) {
  const v = ctx.view!;
  const root = ctx.root;
  const pill = $('[data-table-pill]');
  if (pill) {
    // 手机上只显示人数，电脑上「桌名 · 人数」
    pill.innerHTML = `<span class="pill-name">${esc(ctx.name)} · </span>${v.seats.length}/${v.limit}`;
    pill.title = `${v.seats.length} of ${v.limit} seats taken`;
    pill.removeAttribute('hidden');
  }
  document.title = `${ctx.name} | Pilfer Party`;
  root.classList.toggle('is-final', v.phase === 'final');
  $('[data-h1]', root)!.textContent = v.phase === 'final' ? 'Christmas Eve' : `Day ${v.dayNo}`;
  $('[data-sub]', root)!.textContent = v.phase === 'final' ? `${ctx.name} · Final results` : `${ctx.name} · Steals land at midnight`;
  $('[data-sub]', root)!.title = `Midnight in ${ctx.tz.replace(/_/g, ' ')}`;
  setTableContent(root, panelHtml(ctx), v.seats.map((s) => seatHtml(ctx, s)).join('') + openSeatsHtml(ctx));
  const rep = $('[data-report]', root)!;
  rep.innerHTML = reportHtml(ctx);
  rep.hidden = !ctx.report;
  const ex = $('[data-extras]', root)!;
  ex.innerHTML = ctx.example ? '' : extrasHtml(ctx);
  ex.hidden = !ex.innerHTML;
  const inv = $<HTMLInputElement>('[data-invite]', root);
  if (inv) inv.value = tableUrl(ctx.id);
  bind(ctx);
}

function movedDots(v: TableView): string {
  return `<div class="moved" aria-hidden="true">${v.seats.map((s) => `<i class="${s.moved ? 'on' : ''}"></i>`).join('')}</div><p class="note">${v.movedCount} of ${v.seats.length} have moved</p>`;
}

function todayTag(type: string): string {
  return `<div class="tg">${giftIcon(type, 'gi gi-l')}<span>${esc(giftName(type))}</span></div>`;
}

function inviteBtn(): string {
  return `<button class="btn plain" data-copy>Copy invite link</button>`;
}

function panelHtml(ctx: Ctx): string {
  const v = ctx.view!;
  const me = v.me;
  const seated = !!me && v.seats.includes(me);
  if (v.phase === 'final') return finalPanel(ctx);
  // 还没入座
  if (!seated) {
    if (me && v.overflow.includes(me)) return `<h2 class="d">Table is full</h2><p class="note">All ${v.limit} seats are taken.</p>`;
    if (v.seats.length >= v.limit) return `<h2 class="d">Table is full</h2><p class="note">All ${v.limit} seats are taken. You can still watch.</p>`;
    if (!ctx.me.canPlay)
      return `<h2 class="d">Take a seat</h2><p class="note">Sign in with Google to play. Watching is free.</p><button class="btn red" data-gf-login data-login>Sign in with Google</button>`;
    return `<h2 class="d">Take a seat</h2><label class="fld"><span>Your name at this table</span><input data-seat-name maxlength="20" autocomplete="nickname" value="${esc(ctx.me.suggest)}" placeholder="First name"></label><button class="btn red" data-join>Take a seat</button><p class="note" data-msg></p>`;
  }
  if (v.phase === 'counting') return `<h2 class="d">Your move</h2><p class="big-note">Counting last night’s steals</p><p class="note">Check back in a few minutes.</p><button class="btn plain" disabled>Unwrap</button>`;
  if (v.phase === 'waiting')
    return `<h2 class="d">Your move</h2><p class="big-note">Waiting for ${MIN_PLAYERS} players</p><p class="note">${v.seats.length} of ${MIN_PLAYERS} seated. Send the link to your friends.</p>${inviteBtn()}`;
  // 已出手
  if (ctx.myMove) {
    if (ctx.myMove.a === 'open' && me.gift)
      return `<h2 class="d">Your move</h2><p class="eyebrow">Yours now</p>${todayTag(me.gift.type)}<button class="btn plain" data-share-unwrap>${shareLabel()}</button><p class="note">Steals land at midnight.</p>${movedDots(v)}`;
    const went = ctx.myMove.gt ? `Trying to steal ${esc(giftName(ctx.myMove.gt))}` : 'Move saved for tonight';
    return `<h2 class="d">Your move</h2>${ctx.myMove.gt ? giftIcon(ctx.myMove.gt, 'gi gi-l') : ''}<p class="big-note">${went}</p><p class="note">Results after midnight.</p>${movedDots(v)}`;
  }
  const held = me.gift ? giftName(me.gift.type) : 'your gift';
  if (ctx.mode === 'steal')
    return `<h2 class="d">Pick a gift</h2><p class="note">Tap a gift on the table to steal it. You hand over your ${esc(held)}.</p><button class="btn plain" data-cancel>Cancel</button>`;
  if (ctx.mode === 'confirm-steal' && ctx.target?.gift) {
    const t = ctx.target;
    return `<h2 class="d">Steal it?</h2>${giftIcon(t.gift!.type, 'gi gi-l')}<p class="big-note">${esc(giftName(t.gift!.type))}</p><p class="note">From ${esc(t.name)}. They get your ${esc(held)} if it works. Results after midnight.</p><div class="row2"><button class="btn red" data-do-steal>Steal</button><button class="btn plain" data-cancel>Back</button></div><p class="note" data-msg></p>`;
  }
  if (ctx.mode === 'confirm-unwrap' && me.today) {
    const lockedMine = !!me.gift && (me.gift.locked || !!ctx.unlocked[paidKey.lock(ctx.id, v.today, me.gift.id)]);
    return `<h2 class="d">Unwrap it?</h2>${todayTag(me.today)}<p class="note">${esc(giftName(me.today))} replaces your ${esc(held)}. The old one is gone for good.</p>${lockedMine ? `<p class="warn">${esc(LOCK_FINE_PRINT)}</p>` : ''}<div class="row2"><button class="btn red" data-do-unwrap>Unwrap</button><button class="btn plain" data-cancel>Back</button></div><p class="note" data-msg></p>`;
  }
  if (!me.today) return `<h2 class="d">Your move</h2><p class="note">Loading today’s gift…</p>`;
  return `<h2 class="d">Your move</h2><p class="eyebrow">Today’s gift</p>${todayTag(me.today)}<div class="row2"><button class="btn red" data-unwrap>Unwrap</button><button class="btn plain" data-steal>Steal</button></div><p class="note">Unwrap swaps out your ${esc(held)}. One move a day.</p>${movedDots(v)}`;
}

function finalPanel(ctx: Ctx): string {
  const st = ctx.view!.state!;
  const aw = awardLines(st, ctx.names);
  return `<h2 class="d">Final results</h2><div class="awards">${aw
    .map((a) => `<div class="aw">${giftIcon(a.gift, 'gi')}<div><small>${esc(a.title)}</small><b>${esc(a.names)}</b>${a.detail ? `<span>${esc(a.detail)}</span>` : ''}</div></div>`)
    .join('')}</div><button class="btn red" data-share-final>${shareLabel()} the results</button>`;
}

/** 金色礼盒的蝴蝶结（压在礼物图标上方）；读屏念 Gold wrap */
const GOLD_BOW =
  '<span class="bow" role="img" aria-label="Gold wrap"><svg viewBox="0 0 48 22" width="48" height="22" aria-hidden="true"><path d="M24 11C18 2 6 0 6 7s12 5 18 4c6 1 18 3 18-4S30 2 24 11z" fill="var(--gold)" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/><path d="M21 11l-6 10M27 11l6 10" stroke="var(--gold)" stroke-width="5" stroke-linecap="round"/><path d="M21 11l-6 10M27 11l6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".55"/><circle cx="24" cy="11" r="4" fill="var(--gold)" stroke="currentColor" stroke-width="2.5"/></svg></span>';

function seatHtml(ctx: Ctx, s: SeatView): string {
  const v = ctx.view!;
  const picking = ctx.mode === 'steal' && v.phase === 'open';
  const can = stealable(s);
  const gold = seatIsGold(ctx.id, s, ctx.unlocked);
  const myLock = s.me && !!s.gift && !!ctx.unlocked[paidKey.lock(ctx.id, v.today, s.gift.id)];
  const locked = !!s.gift && (s.gift.locked || s.gift.steals >= MAX_STEALS);
  const steals = s.gift?.steals ?? 0;
  const pips = Array.from({ length: MAX_STEALS }, (_, i) => `<i class="${i < steals ? 'on' : ''}"></i>`).join('');
  const status = v.phase === 'open' ? `<span class="chip ${s.moved ? 'on' : ''}">${s.moved ? 'Moved' : 'Not yet'}</span>` : '';
  const stamp = v.phase === 'final' ? '<span class="stamp">FINAL</span>' : locked || myLock ? '<span class="stamp">LOCKED</span>' : '';
  const td = s.today ? `<span class="td" title="Today’s gift: ${esc(giftName(s.today))}">${giftIcon(s.today, 'gi gi-s')}</span>` : '';
  const inner = `<span class="hole" aria-hidden="true"></span>${td}<span class="who"><span>${esc(s.name || 'Player')}</span>${s.me ? '<em>(you)</em>' : ''}</span>${gold ? GOLD_BOW : ''}<span class="gw">${
    s.gift ? giftIcon(s.gift.type, 'gi gi-m') : giftIcon(null, 'gi gi-m')
  }${stamp}</span><span class="gn">${s.gift ? esc(giftName(s.gift.type)) : 'Revealed at midnight'}</span><span class="pips">${pips}<span>${steals}/${MAX_STEALS} steals</span></span>${status}`;
  const cls = `tag${s.me ? ' me' : ''}${gold ? ' gold' : ''}`;
  if (picking && !s.me) {
    if (can.ok) return `<button class="${cls} pickable" data-pick="${s.secs}" aria-label="Steal ${esc(giftName(s.gift?.type))} from ${esc(s.name)}">${inner}</button>`;
    const why = can.why === 'maxed' ? 'Locked for good' : 'Not revealed yet';
    return `<div class="${cls} off">${inner}<span class="why">${why}</span></div>`;
  }
  return `<div class="${cls}">${inner}</div>`;
}

function openSeatsHtml(ctx: Ctx): string {
  const v = ctx.view!;
  if (v.phase === 'final') return '';
  const n = Math.max(0, Math.min(v.limit, Math.max(MIN_PLAYERS, v.seats.length + 1)) - v.seats.length);
  return Array.from({ length: n }, () => `<div class="tag open-seat"><span class="hole" aria-hidden="true"></span><span class="who"><span>Open seat</span></span></div>`).join('');
}

function reportHtml(ctx: Ctx): string {
  const st = ctx.report;
  if (!st) return '';
  const n = ctx.names;
  const lines = reportLines(st, n);
  const chains = drawnChains(st.chains);
  const mine = ctx.view?.me?.entry ? personalLine(st, ctx.view.me.entry, n) : null;
  const refunds = ctx.view?.me?.entry ? refundLines(st, ctx.view.me.entry, n, prettyDay) : [];
  const dayNo = daysBetween(localDay(ctx.tz, ctx.created), st.day) + 1;
  const chainHtml = chains
    .map(
      (c) =>
        `<div class="chain"><p class="chain-h"><b>${esc(chainLabel(c))}</b><span>${esc(ARROW_LEGEND)}</span></p><div class="chain-row">${[...c.players, ...(c.kind === 'cycle' ? [c.players[0]!] : [])]
          .map((p, i, all) => `<span class="cp">${esc(n.name(p))}</span>${i < all.length - 1 ? '<span class="ar" aria-label="stole from">→</span>' : ''}`)
          .join('')}</div><small>${esc(chainCaption(c, n))}</small></div>`
    )
    .join('');
  const cards = lines.length
    ? lines
        .map(
          (l) =>
            `<div class="ev">${giftIcon(l.gift, 'gi')}<div><b>${esc(l.text)}</b>${l.small ? `<small>${esc(l.small)}</small>` : ''}${l.quip ? `<small class="quip">${esc(l.quip)}</small>` : ''}</div><span class="st ${l.stamp === 'STOLEN' || l.stamp === 'BLOCKED' || l.stamp === 'LOCKED' ? '' : 'g'}">${esc(l.stamp)}</span></div>`
        )
        .join('')
    : '<p class="note">A quiet night. Nobody moved.</p>';
  return `<h2 class="sec d">Morning report</h2><p class="sub">Day ${dayNo} · ${esc(prettyDay(st.day))}</p>${refunds.map((r) => `<p class="mine refund">${esc(r)}</p>`).join('')}${mine ? `<p class="mine">${esc(mine)}</p>` : ''}${chainHtml}${cards}<div class="row-btns"><button class="btn red" data-share-report>${shareLabel()} the report</button></div>`;
}

function extrasHtml(ctx: Ctx): string {
  const items = offersNow(ctx);
  if (!items.length) return '';
  return `<h2 class="sec d">Extras</h2><div class="extras">${items
    .map((it) => {
      const x = EXTRAS[it.kind];
      const price = `${x.credits} credits`;
      const btn = it.done ? `<span class="chip on">${x.doneLabel}</span>` : `<button class="btn plain sm" data-extra="${it.kind}" ${!it.on ? 'disabled' : ''}>Get it</button>`;
      return `<div class="ex"><div><b>${esc(x.title)}</b><small>${esc(x.blurb)}</small><small class="price">${esc(price)}</small></div>${btn}</div>`;
    })
    .join('')}</div>${ctx.credits !== null ? `<p class="balance">Your credits: <b>${ctx.credits}</b>${ctx.payPaused !== false ? '' : ' · <a href="/extras#packs-h">Buy credits</a>'}</p>` : ''}<p class="note">Extras never help anyone win a steal. <a href="/extras">How extras work</a></p>`;
}

function bind(ctx: Ctx) {
  const root = ctx.root;
  const v = ctx.view!;
  const on = (sel: string, f: (el: HTMLElement) => void) => root.querySelectorAll<HTMLElement>(sel).forEach((el) => el.addEventListener('click', () => f(el)));
  // 付款成功的提示只在刚从结账页回来那一次显示（引擎显示后已把地址里的标记去掉，刷新不会再出）；入座、拆、抢、买装饰任何一个操作就收起。
  // 「付款确认中」不收：钱还没到，要一直告诉他
  on('[data-join],[data-unwrap],[data-steal],[data-pick],[data-extra]', () => hidePaidNote());
  on('[data-copy]', (el) => copyInvite(ctx, el));
  on('[data-join]', () => void join(ctx));
  if (ctx.example) {
    // 示例桌：拆 / 抢只提示，不交任何东西
    on('[data-unwrap],[data-steal],[data-join]', () => exampleNotice());
  } else {
    on('[data-unwrap]', () => setMode(ctx, 'confirm-unwrap'));
    on('[data-steal]', () => setMode(ctx, 'steal'));
  }
  on('[data-cancel]', () => setMode(ctx, 'idle'));
  on('[data-pick]', (el) => {
    ctx.target = v.seats.find((s) => String(s.secs) === el.getAttribute('data-pick')) ?? null;
    setMode(ctx, ctx.target ? 'confirm-steal' : 'idle');
    $('[data-panel]', root)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  on('[data-do-unwrap]', () => void act(ctx, 'open'));
  on('[data-do-steal]', () => void act(ctx, 'steal'));
  on('[data-login]', () => window.GF?.login());
  on('[data-share-unwrap]', (el) => {
    const g = v.me?.gift;
    if (g) void shareImage(() => drawGiftCard({ kind: 'unwrap', name: v.me!.name, gift: g.type, giftName: giftName(g.type), top: `${ctx.name} · Day ${v.dayNo}` }), 'pilfer-unwrap.png', `I unwrapped ${giftName(g.type)}`, el as HTMLButtonElement);
  });
  on('[data-share-report]', (el) => void shareReport(ctx, el as HTMLButtonElement));
  on('[data-share-final]', (el) => void shareFinal(ctx, el as HTMLButtonElement));
  on('[data-extra]', (el) => void buy(ctx, el.getAttribute('data-extra') as ExtraKind));
}

function hidePaidNote() {
  document.querySelectorAll<HTMLElement>('[data-gf-if-paid]').forEach((el) => (el.hidden = true));
}

function setMode(ctx: Ctx, mode: Ctx['mode']) {
  ctx.mode = mode;
  if (mode === 'idle') ctx.target = null;
  render(ctx);
}

async function copyInvite(ctx: Ctx, el: HTMLElement) {
  const url = tableUrl(ctx.id);
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const i = $<HTMLInputElement>('[data-invite]', ctx.root);
    i?.select();
    document.execCommand?.('copy');
  }
  const old = el.textContent;
  el.textContent = 'Copied';
  setTimeout(() => (el.textContent = old), 2000);
}

async function join(ctx: Ctx) {
  const input = $<HTMLInputElement>('[data-seat-name]', ctx.root);
  const msg = $('[data-msg]', ctx.root);
  const name = (input?.value || '').trim().replace(/\s+/g, ' ').slice(0, 20);
  if (!name) {
    if (msg) msg.textContent = 'Add a name first.';
    input?.focus();
    return;
  }
  if (!ctx.me.entry) return;
  ctx.busy = true;
  const btn = $<HTMLButtonElement>('[data-join]', ctx.root);
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = 'Finding your seat…';
  try {
    const g = gfs();
    await g.setName(name);
    const r = await g.score(GAME, seatSecs(Date.now()), seatsScope(ctx.id));
    await g.pick(GAME, seatsScope(ctx.id), 'roster', rosterChoice(r.best, ctx.me.entry)).catch((e: GfsError) => {
      if (!e.queued) throw e;
    });
    ctx.busy = false;
    await refresh(ctx);
    const me = ctx.view?.me;
    if (me?.gift && ctx.view?.seats.includes(me)) void showGiftCard({ kind: 'seat', name: me.name || name, gift: me.gift.type, top: `${ctx.name} · Day ${ctx.view.dayNo}` });
  } catch (e) {
    ctx.busy = false;
    if (msg) msg.textContent = errText(e);
    if (btn) btn.disabled = false;
  }
}

async function act(ctx: Ctx, a: 'open' | 'steal') {
  const v = ctx.view!;
  const me = v.me;
  if (!me || !me.entry || v.phase !== 'open' || ctx.busy) return;
  const target = a === 'steal' ? ctx.target : null;
  if (a === 'steal' && (!target?.gift || !stealable(target).ok)) return setMode(ctx, 'idle');
  const msg = $('[data-msg]', ctx.root);
  ctx.busy = true;
  ctx.root.querySelectorAll<HTMLButtonElement>('[data-do-steal],[data-do-unwrap]').forEach((b) => (b.disabled = true));
  const g = gfs();
  const day = v.today;
  try {
    // 每人每天一次：选择统计在服务器上原子去重，第二次 counted=false
    let first = true;
    try {
      const r = await g.pick(GAME, dayScope(ctx.id, day), 'act', 'done');
      first = r.counted !== false;
    } catch (e) {
      if (!(e as GfsError).queued) throw e;
    }
    if (!first) {
      ctx.busy = false;
      ctx.mode = 'idle';
      if (msg) msg.textContent = 'You already moved today.';
      await refresh(ctx);
      return;
    }
    const rec: Record<string, string> = { kind: 'act', t: ctx.id, d: day, a };
    if (target?.gift) rec.g = target.gift.id;
    try {
      await g.rec.create(GAME, rec);
    } catch (e) {
      if (!(e as GfsError).queued) throw e;
    }
    g.score(GAME, me.secs, actedScope(ctx.id, day)).catch(() => {});
    const s = await loadSave();
    s.moves[moveKey(ctx.id, day)] = { a, ...(target?.gift ? { g: target.gift.id, gt: target.gift.type } : {}) };
    await writeSave(s);
    ctx.busy = false;
    ctx.mode = 'idle';
    ctx.target = null;
    await refresh(ctx);
    if (a === 'open') void showGiftCard({ kind: 'unwrap', name: me.name, gift: unwrapped(ctx.id, me.entry, day).type, top: `${ctx.name} · Day ${v.dayNo}` });
  } catch (e) {
    ctx.busy = false;
    if (msg) msg.textContent = errText(e);
    ctx.root.querySelectorAll<HTMLButtonElement>('[data-do-steal],[data-do-unwrap]').forEach((b) => (b.disabled = false));
  }
}

function reportImageInput(ctx: Ctx): Parameters<typeof drawReport>[0] {
  const st = ctx.report!;
  const n = ctx.names;
  const longest = drawnChains(st.chains)[0] ?? null;
  return {
    top: `${ctx.name} · ${prettyDay(st.day)}`,
    chain: longest ? { label: chainLabel(longest), legend: ARROW_LEGEND, names: longest.players.map(n.name), cycle: longest.kind === 'cycle' } : null,
    lines: reportLines(st, n),
  };
}

async function shareReport(ctx: Ctx, btn: HTMLButtonElement) {
  if (!ctx.report) return;
  await shareImage(() => drawReport(reportImageInput(ctx)), `pilfer-report-${ctx.report.day}.png`, `Morning report from ${ctx.name}`, btn);
}

async function shareFinal(ctx: Ctx, btn: HTMLButtonElement) {
  const st = ctx.view?.state;
  if (!st) return;
  await shareImage(
    () => drawFinal({ top: `${ctx.name} · Christmas Eve`, awards: awardLines(st, ctx.names), seats: st.seats.map((s) => ({ name: s.name, gift: s.gift.type })) }),
    'pilfer-final.png',
    `Final results from ${ctx.name}`,
    btn
  );
}

async function buy(ctx: Ctx, kind: ExtraKind) {
  const v = ctx.view!;
  const me = v.me;
  const x = EXTRAS[kind];
  if (!me?.gift) return;
  // 打开时就定下买的是哪一个（今晚的哪件礼物）；点确认时这个键必须还能买，否则不扣积分
  const key = offersNow(ctx).find((o) => o.kind === kind)?.key;
  if (!key || !offerOpen(ctx, kind, key)) {
    await refresh(ctx);
    return;
  }
  const signedIn = !!ctx.me.member && !!window.GF;
  if (signedIn) {
    // 等服务器回话时挡住连点（否则慢网会弹出两个确认框）
    if (ctx.busy) return;
    ctx.busy = true;
    const gf = window.GF!;
    const m = await (gf.refresh ? gf.refresh() : gf.me()).catch(() => null);
    ctx.busy = false;
    // 没问到（断网、服务器忙）：引擎不报错，只回没有 paused 的状态。不拿旧余额开框，请他再试
    if (!m?.paused) {
      dialog(`<div class="dlg-in"><h2 class="d">${esc(x.title)}</h2><p>${esc(PAY_UNKNOWN)}</p><button class="btn plain" type="button" data-close>Close</button></div>`);
      return;
    }
    setAccount(ctx, m);
    // 刚问到的余额、收款开关可能和按钮画出来时不一样：买不了了就不开框，重画一次
    if (!offerOpen(ctx, kind, key)) {
      render(ctx);
      return;
    }
  }
  const target = kind === 'big' ? `${ctx.name}` : giftName(me.gift.type);
  const text = x
    .confirm(target)
    .map((t, i) => `<p class="${kind === 'lock' && i === 3 ? 'warn' : ''}">${esc(t)}</p>`)
    .join('');
  const have = ctx.credits ?? 0;
  const enough = signedIn && have >= x.credits;
  let action: string;
  if (!signedIn) action = `<p class="note">Sign in to get extras.</p><div class="row2"><button class="btn red" data-signin>Sign in with Google</button><button class="btn plain" data-close>Cancel</button></div>`;
  else if (enough) action = `<p class="note">You have ${have} credits.</p><div class="row2"><button class="btn red" data-ok>Use ${x.credits} credits</button><button class="btn plain" data-close>Cancel</button></div>`;
  else action = `<p class="note">You have ${have} credits. You need ${x.credits}.</p><div class="dlg-packs" data-packs>${PACK_KEYS.map((k, i) => `<button class="btn ${i === 0 ? 'red' : 'plain'}" data-gf-buy="${k}">Buy credits</button>`).join('')}</div><button class="btn plain" data-close>Cancel</button>`;
  const d = dialog(`<div class="dlg-in dlg-left"><h2 class="d">${esc(x.title)}</h2>${text}<p class="big-note">${x.credits} credits</p>${action}<p class="note" data-m></p></div>`);
  $('[data-signin]', d.el)?.addEventListener('click', () => window.GF?.login());
  // 积分包按钮：引擎的 data-gf-buy（点了去付款，付完回到这一页、余额自动刷新）；按钮上写几个积分、多少钱
  if (!enough && signedIn && window.GF?.pay) {
    window.GF.pay
      .products()
      .then((list) => {
        // 主按钮给买了就够用的最小那一档，别的用白底描边
        const need = x.credits - have;
        const fits = list.filter((p) => (PACK_KEYS as readonly string[]).includes(p.key) && p.credits >= need).sort((a, b) => a.credits - b.credits)[0];
        d.el.querySelectorAll<HTMLButtonElement>('[data-packs] [data-gf-buy]').forEach((b) => {
          const p = list.find((x) => x.key === b.getAttribute('data-gf-buy'));
          if (p) b.textContent = `Buy ${p.credits} credits · ${p.price_text}`;
          if (fits) {
            const main = p?.key === fits.key;
            b.classList.toggle('red', main);
            b.classList.toggle('plain', !main);
          }
        });
      })
      .catch(() => {});
  }
  $('[data-ok]', d.el)?.addEventListener('click', async () => {
    const m = $('[data-m]', d.el)!;
    m.textContent = 'Using credits…';
    try {
      // 确认框开着的时候过了零点、进了结算、礼物换了：打开时定下的那一个已经不能买，不扣积分，关掉重新看
      const res = await confirmSpend(ctx, kind, key, () => window.GF!.credits.spend(key, x.credits, x.note(target)));
      if (!res.ok) {
        d.close();
        await refresh(ctx);
        return;
      }
      const r = res.result;
      if (typeof r.credits === 'number') ctx.credits = r.credits;
      await claimPaid(ctx, [key]);
      d.close();
      await refresh(ctx);
    } catch (e) {
      m.textContent = errText(e);
    }
  });
}

// ---------- 账号页 ----------
/** 删号：引擎 POST /_auth/delete（JSON {confirm: true}，要本站页面发、要登录），成功后会话 cookie 已清，回首页 */
function initAccount(root: HTMLElement) {
  const btn = $<HTMLButtonElement>('[data-delete-account]', root);
  const msg = $('[data-msg]', root);
  if (!btn || !msg) return;
  btn.addEventListener('click', () => {
    const d = dialog(`<div class="dlg-in"><h2>Delete your account?</h2><p>This will permanently delete your account, unused credits, seats, moves, and any tables you started (ending them for the other players). This can’t be undone.</p><button class="btn red" type="button" data-yes>Delete permanently</button><button class="btn plain" type="button" data-close>Keep my account</button></div>`);
    $<HTMLButtonElement>('[data-yes]', d.el)!.addEventListener('click', async () => {
      d.close();
      btn.disabled = true;
      msg.textContent = 'Deleting…';
      try {
        const r = await fetch('/_auth/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
        if (r.ok) {
          msg.textContent = 'Your account has been deleted.';
          setTimeout(() => location.assign('/'), 1200);
          return;
        }
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        msg.textContent = e.error === 'not_logged_in' ? 'You’re signed out. Sign in again to delete your account.' : 'Couldn’t delete your account. Try again, or email support@pilferparty.com.';
      } catch {
        msg.textContent = 'Couldn’t connect to Pilfer Party. Check your internet connection and try again.';
      }
      btn.disabled = false;
    });
  });
}

// ---------- 示例桌 /example ----------
function exampleNotice() {
  dialog(`<div class="dlg-in"><h2 class="d">Example table</h2><p>This is an example table. Nothing you do here counts.</p><div class="row2"><a class="btn red" href="/new">Start a table</a><button class="btn plain" data-close>Close</button></div></div>`);
}

const EXAMPLE_VIEWS = ['today', 'report', 'final'] as const;

function initExample(root: HTMLElement) {
  const v = new URL(location.href).searchParams.get('view');
  const view = (EXAMPLE_VIEWS as readonly string[]).includes(v ?? '') ? (v as Ctx['example']) : 'today';
  root.querySelectorAll<HTMLAnchorElement>('[data-example-view]').forEach((a) => {
    if (a.getAttribute('data-example-view') === view) a.setAttribute('aria-current', 'page');
  });
  const ctx: Ctx = {
    root,
    id: EXAMPLE.table,
    name: EXAMPLE.name,
    tz: EXAMPLE.tz,
    created: EXAMPLE.created,
    me: { canPlay: true, entry: EXAMPLE.me, member: null, suggest: '' },
    view: null,
    names: namer(null),
    myMove: null,
    mode: 'idle',
    target: null,
    unlocked: {},
    report: null,
    busy: false,
    credits: null,
    example: view,
  };
  void exampleRefresh(ctx);
}

async function exampleRefresh(ctx: Ctx) {
  const f = EXAMPLE;
  const final = ctx.example === 'final';
  const state = (final ? f.final : f.report) as TableState;
  // 「现在」：今天下午（进行中），或平安夜之后（最终结果）
  const now = final ? dayEnd(f.tz, FINAL_DAY) + 10 * 3_600_000 : dayEnd(f.tz, addDays(f.today, -1)) + 15 * 3_600_000;
  const secs = (ms: number) => seatSecs(ms);
  const seats = f.seats.map((s) => ({ name: s.name, score: secs(s.joined), me: s.entry === f.me }));
  const roster = f.seats.map((s) => rosterChoice(secs(s.joined), s.entry));
  const acted = final ? [] : f.seats.filter((s) => f.moved.includes(s.entry)).map((s) => ({ name: s.name, score: secs(s.joined) }));
  const view = buildTable({ table: f.table, tz: f.tz, created: f.created, now, state, seats, roster, acted });
  ctx.view = view;
  ctx.names = namer(state);
  ctx.report = state;
  render(ctx);
  // 早报和平安夜：把竖图画出来放在页面上预览
  if (ctx.example === 'today') return;
  const host = $(ctx.example === 'final' ? '[data-panel]' : '[data-report]', ctx.root);
  if (!host) return;
  // 先给竖图留出位置，避免画好后把下方的座位或早报推走。
  const fig = document.createElement('figure');
  fig.className = 'example-preview';
  fig.innerHTML = `<img alt="${ctx.example === 'final' ? 'Final results image' : 'Morning report image'}" width="1080" height="1920"><figcaption>The image players share to their group chat</figcaption>`;
  fig.style.visibility = 'hidden';
  host.appendChild(fig);
  // 让浏览器先画出完整布局，避免滚动和骨架替换挤在同一帧。
  requestAnimationFrame(() => requestAnimationFrame(() => host.scrollIntoView({ block: 'start' })));
  try {
    const cv =
      ctx.example === 'final'
        ? await drawFinal({ top: `${ctx.name} · Christmas Eve`, awards: awardLines(state, ctx.names), seats: state.seats.map((s) => ({ name: s.name, gift: s.gift.type })) })
        : await drawReport(reportImageInput(ctx));
    $<HTMLImageElement>('img', fig)!.src = cv.toDataURL('image/png');
    fig.style.visibility = '';
  } catch {
    fig.remove();
  }
}

function boot() {
  // 任何页面上点积分包的购买按钮（定价页、桌子页的确认框）：上一次的付款成功提示收起，免得这次没付成还挂着。
  // 定价页没有 data-page，要放在下面提前退出之前
  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.closest?.('[data-gf-buy]')) hidePaidNote();
  });
  // 定价页：没问到账号状态时（没有 paused），引擎会当成收款开着、放出购买按钮；等它画完再藏回去，换成重试的说明
  document.addEventListener('gf:me', (e) => {
    const unknown = !(e as CustomEvent<GfMe>).detail?.paused;
    queueMicrotask(() => {
      document.querySelectorAll<HTMLElement>('[data-pay-unknown]').forEach((el) => (el.hidden = !unknown));
      if (unknown) document.querySelectorAll<HTMLElement>('[data-gf-if-open="pay"]').forEach((el) => (el.hidden = true));
    });
  });
  const root = document.querySelector<HTMLElement>('[data-page]');
  const page = root?.getAttribute('data-page');
  if (!root) return;
  if (page === 'table') void initTable(root).catch(() => tableError(root, `<p class="note">Couldn’t load this table. Refresh to try again.</p>`));
  else if (page === 'new') initNew(root);
  else if (page === 'example') initExample(root);
  else if (page === 'account') initAccount(root);
  // 礼物清单页：图标内联
  document.querySelectorAll<HTMLElement>('[data-gift-icon]').forEach((el) => (el.innerHTML = iconSvg(el.getAttribute('data-gift-icon'))));
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

