/**
 * 竖图（1080×1920）：入座、拆礼物、早报战报、平安夜最终结果。全在访客浏览器里用 canvas 画，颜色跟随当时的主题。
 * 图上只放玩家名（超过 12 个字符截断）、桌名和预设的句子。
 */
import { iconForCanvas } from './icons.ts';
import type { Line } from './report.ts';

const W = 1080;
const H = 1920;
const DISPLAY = "'Bowlby One', 'Arial Black', sans-serif";
const BODY = "Figtree, system-ui, sans-serif";

interface Palette {
  bg: string;
  panel: string;
  ink: string;
  muted: string;
  red: string;
  gold: string;
  stripe: string;
}

function palette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const v = (k: string, d: string) => cs.getPropertyValue(k).trim() || d;
  return {
    bg: v('--bg', '#f6efe2'),
    panel: v('--panel', '#fffaf0'),
    ink: v('--ink', '#14342b'),
    muted: v('--muted', '#4f6259'),
    red: v('--red', '#b8232f'),
    gold: v('--gold', '#e2a52b'),
    stripe: v('--stripe2', '#fffaf0'),
  };
}

export const clip = (s: string, n = 12): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function icon(type: string | null, p: Palette): Promise<HTMLImageElement> {
  const svg = iconForCanvas(type, { ink: p.ink, red: p.red, gold: p.gold, panel: p.panel });
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
}

function rr(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** 按宽度断行；超过 maxLines 行就把字号缩小再试 */
function fitLines(c: CanvasRenderingContext2D, text: string, font: (px: number) => string, start: number, min: number, width: number, maxLines: number): { px: number; lines: string[] } {
  for (let px = start; px >= min; px -= 4) {
    c.font = font(px);
    const lines = wrap(c, text, width);
    if (lines.length <= maxLines && lines.every((l) => c.measureText(l).width <= width)) return { px, lines };
  }
  c.font = font(min);
  return { px: min, lines: wrap(c, text, width).slice(0, maxLines) };
}

function wrap(c: CanvasRenderingContext2D, text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (c.measureText(t).width <= width || !cur) cur = t;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}


async function base(p: Palette, top: string, title: string): Promise<{ cv: HTMLCanvasElement; c: CanvasRenderingContext2D; y: number }> {
  try {
    await Promise.all([document.fonts.load(`128px ${DISPLAY}`), document.fonts.load(`700 40px ${BODY}`), document.fonts.load(`500 40px ${BODY}`)]);
  } catch {
    /* 字体没加载好就用后备字体 */
  }
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const c = cv.getContext('2d')!;
  c.fillStyle = p.bg;
  c.fillRect(0, 0, W, H);
  // 包装带
  c.save();
  c.beginPath();
  c.rect(0, 0, W, 44);
  c.clip();
  c.fillStyle = p.stripe;
  c.fillRect(0, 0, W, 44);
  c.fillStyle = p.red;
  for (let x = -88; x < W + 88; x += 88) {
    c.beginPath();
    c.moveTo(x, 44);
    c.lineTo(x + 44, 44);
    c.lineTo(x + 88, 0);
    c.lineTo(x + 44, 0);
    c.closePath();
    c.fill();
  }
  c.restore();
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  // 桌名 · 第几天：放不下就缩小字号，不截断
  const t = fitLines(c, top, (px) => `600 ${px}px ${BODY}`, 40, 24, W - 120, 1);
  c.fillStyle = p.muted;
  c.font = `600 ${t.px}px ${BODY}`;
  c.fillText(t.lines[0] ?? '', W / 2, 160);
  // 大标题，最多两行
  const big = fitLines(c, title.toUpperCase(), (px) => `${px}px ${DISPLAY}`, 128, 72, W - 120, 2);
  c.fillStyle = p.ink;
  c.font = `${big.px}px ${DISPLAY}`;
  let y = 200 + big.px;
  for (const l of big.lines) {
    c.fillText(l, W / 2, y);
    y += big.px * 0.98;
  }
  // 页脚
  c.font = `44px ${DISPLAY}`;
  c.fillText('PILFER PARTY', W / 2, H - 150);
  c.fillStyle = p.muted;
  c.font = `600 34px ${BODY}`;
  c.fillText('pilferparty.com', W / 2, H - 98);
  return { cv, c, y };
}

/** 入座 / 拆礼物：一个大圆盘里放礼物图标，下面礼物名 */
export async function drawGiftCard(o: { kind: 'seat' | 'unwrap'; name: string; gift: string; giftName: string; top: string }): Promise<HTMLCanvasElement> {
  const p = palette();
  const title = o.kind === 'seat' ? `${clip(o.name)} took a seat` : `${clip(o.name)} unwrapped`;
  const { cv, c, y } = await base(p, o.top, title);
  const cy = Math.max(y + 60 + 310, 900);
  c.fillStyle = p.ink;
  c.beginPath();
  c.arc(W / 2, cy + 18, 310, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = p.panel;
  c.strokeStyle = p.ink;
  c.lineWidth = 8;
  c.beginPath();
  c.arc(W / 2, cy, 306, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  const img = await icon(o.gift, p);
  c.drawImage(img, W / 2 - 200, cy - 200, 400, 400);
  // 礼物名用标题字体、全大写，最多两行，放不下就缩小
  const g = fitLines(c, o.giftName.toUpperCase(), (px) => `${px}px ${DISPLAY}`, 80, 44, W - 160, 2);
  c.fillStyle = p.ink;
  c.font = `${g.px}px ${DISPLAY}`;
  let gy = cy + 310 + 60 + g.px;
  for (const l of g.lines) {
    c.fillText(l, W / 2, gy);
    gy += g.px * 1.05;
  }
  return cv;
}

function stampColor(stamp: Line['stamp'], p: Palette): string {
  return stamp === 'STOLEN' || stamp === 'BLOCKED' || stamp === 'LOCKED' ? p.red : p.ink;
}

/** 竖图里列表最多到哪（页脚上方约 200） */
const LIST_BOTTOM = H - 195 - 200;

/** 早报战报：三人以上的连环放最上面（一行箭头），下面最多 5 条事件卡片；礼物名不截断，每条最多两行 */
export async function drawReport(o: { top: string; chain: { label: string; legend: string; names: string[]; cycle: boolean } | null; lines: Line[] }): Promise<HTMLCanvasElement> {
  const p = palette();
  const { cv, c, y } = await base(p, o.top, 'Morning report');
  let cy = y + 30;
  if (o.chain) {
    const names = o.chain.names.map((n) => clip(n, 10));
    const row = names.join('  →  ') + (o.chain.cycle ? '  →  ' + names[0] : '');
    const f = fitLines(c, row, (px) => `700 ${px}px ${BODY}`, 52, 26, W - 220, 1);
    c.font = `500 30px ${BODY}`;
    // 链框只放小标题和箭头；「谁拿到了什么」下面的条目里有，不重复
    const h = 160;
    rr(c, 80, cy, W - 160, h, 36);
    c.fillStyle = p.panel;
    c.fill();
    c.strokeStyle = p.gold;
    c.lineWidth = 6;
    c.stroke();
    c.textAlign = 'center';
    c.fillStyle = p.red;
    c.font = `700 28px ${BODY}`;
    c.fillText(`${o.chain.label}   ·   ${o.chain.legend}`, W / 2, cy + 56);
    c.fillStyle = p.ink;
    c.font = `700 ${f.px}px ${BODY}`;
    c.fillText(f.lines[0] ?? '', W / 2, cy + 126);

    cy += h + 28;
  }
  // 入座的那几条只在没别的事时才上图
  const lines = o.lines.some((l) => l.stamp !== 'NEW') ? o.lines.filter((l) => l.stamp !== 'NEW') : o.lines;
  const max = 5;
  const X = 80;
  const CW = W - 160;
  const TEXT_X = 250;
  const gap = 24;
  // 排版：标题 44 号最多两行，小字 32 号最多两行，放不下就把字缩小（不截断礼物名）；印章在右上角，文字宽度给它让位
  const layout = (l: Line) => {
    c.font = `26px ${DISPLAY}`;
    const sw = c.measureText(l.stamp).width + 28;
    const textW = X + CW - 36 - sw - 16 - TEXT_X;
    const t = fitLines(c, l.text, (px) => `700 ${px}px ${BODY}`, 44, 30, textW, 2);
    const sm = l.small ? fitLines(c, l.small, (px) => `500 ${px}px ${BODY}`, 32, 24, textW, 2) : { px: 32, lines: [] as string[] };
    return { l, sw, t: t.lines, tpx: t.px, sm: sm.lines, spx: sm.px };
  };
  type Laid = ReturnType<typeof layout>;
  const cardH = (x: Laid, pad: number, lh: number) => Math.max(150, pad * 2 + x.t.length * 52 * lh + x.sm.length * 40 * lh);
  const total = (xs: Laid[], pad: number, lh: number) => xs.reduce((sum, x) => sum + cardH(x, pad, lh), 0) + gap * Math.max(0, xs.length - 1);
  // 最多 5 条；放不下（或超过 5 条）时少放几条，剩下的并成「+ N more」
  const all = lines.slice(0, max).map(layout);
  let n = all.length;
  const room = (k: number) => LIST_BOTTOM - cy - (k < lines.length ? 80 : 0);
  if (lines.length > max) n = max - 1;
  while (n > 1 && total(all.slice(0, n), 30, 1) > room(n)) n--;
  const laid = all.slice(0, n);
  const rest = lines.length - laid.length;
  // 条目少于 5 条：放大内边距和行距，让列表撑到页脚上方约 200
  let pad = 30;
  let lh = 1;
  if (laid.length && laid.length < max) {
    for (let k = 0; k < 40 && total(laid, pad + 3, lh + 0.02) <= room(laid.length); k++) {
      pad += 3;
      lh += 0.02;
    }
  }
  for (const x of laid) {
    const h = cardH(x, pad, lh);
    rr(c, X, cy, CW, h, 32);
    c.fillStyle = p.panel;
    c.fill();
    c.strokeStyle = p.ink;
    c.lineWidth = 6;
    c.stroke();
    if (x.l.gift) c.drawImage(await icon(x.l.gift, p), 116, cy + h / 2 - 50, 100, 100);
    c.textAlign = 'left';
    // 文字块在卡片里竖直居中
    const block = x.t.length * 52 * lh + x.sm.length * 40 * lh;
    let ty = cy + (h - block) / 2;
    c.fillStyle = p.ink;
    c.font = `700 ${x.tpx}px ${BODY}`;
    for (const t of x.t) {
      ty += 52 * lh;
      c.fillText(t, TEXT_X, ty - 12);
    }
    c.fillStyle = p.muted;
    c.font = `500 ${x.spx}px ${BODY}`;
    for (const t of x.sm) {
      ty += 40 * lh;
      c.fillText(t, TEXT_X, ty - 8);
    }
    // 歪盖的印章，右上角
    c.save();
    c.translate(X + CW - 36 - x.sw / 2, cy + 46);
    c.rotate(-0.12);
    c.font = `26px ${DISPLAY}`;
    c.strokeStyle = stampColor(x.l.stamp, p);
    c.fillStyle = stampColor(x.l.stamp, p);
    c.lineWidth = 5;
    rr(c, -x.sw / 2, -24, x.sw, 48, 8);
    c.stroke();
    c.textAlign = 'center';
    c.fillText(x.l.stamp, 0, 10);
    c.restore();
    cy += h + gap;
  }
  if (rest > 0) {
    c.textAlign = 'center';
    c.fillStyle = p.muted;
    c.font = `700 40px ${BODY}`;
    c.fillText(`+ ${rest} more`, W / 2, cy + 40);
  }
  if (!lines.length && !o.chain) {
    c.textAlign = 'center';
    c.fillStyle = p.muted;
    c.font = `600 44px ${BODY}`;
    c.fillText('A quiet night. Nobody moved.', W / 2, cy + 80);
  }
  return cv;
}

/** 平安夜最终结果：三项奖（图标 = 获奖者手里那件），下面一排全桌最后各自拿着什么 */
export async function drawFinal(o: { top: string; awards: { title: string; names: string; detail: string; gift: string | null }[]; seats: { name: string; gift: string | null }[] }): Promise<HTMLCanvasElement> {
  const p = palette();
  const { cv, c, y } = await base(p, o.top, 'Final results');
  let cy = y + 30;
  const TX = 280;
  const TW = W - 80 - 40 - TX;
  for (const a of o.awards) {
    c.font = `700 46px ${BODY}`;
    const nm = wrap(c, a.names, TW).slice(0, 2);
    c.font = `500 32px ${BODY}`;
    const dt = a.detail ? wrap(c, a.detail, TW).slice(0, 2) : [];
    const h = Math.max(200, 60 + 40 + nm.length * 56 + dt.length * 42 + 20);
    rr(c, 80, cy, W - 160, h, 36);
    c.fillStyle = p.panel;
    c.fill();
    c.strokeStyle = p.ink;
    c.lineWidth = 6;
    c.stroke();
    if (a.gift) c.drawImage(await icon(a.gift, p), 120, cy + h / 2 - 60, 120, 120);
    c.textAlign = 'left';
    c.fillStyle = p.red;
    c.font = `700 30px ${BODY}`;
    let ty = cy + 72;
    c.fillText(a.title, TX, ty);
    c.fillStyle = p.ink;
    c.font = `700 46px ${BODY}`;
    for (const l of nm) {
      ty += 56;
      c.fillText(l, TX, ty);
    }
    c.fillStyle = p.muted;
    c.font = `500 32px ${BODY}`;
    for (const l of dt) {
      ty += 42;
      c.fillText(l, TX, ty);
    }
    cy += h + 24;
  }
  // 一排小图标：每人最后拿着的
  const list = o.seats.slice(0, 20);
  const per = Math.min(5, list.length || 1);
  const cell = (W - 160) / per;
  cy += 20;
  for (let i = 0; i < list.length; i++) {
    const col = i % per;
    const row = Math.floor(i / per);
    const x = 80 + col * cell + cell / 2;
    const yy = cy + row * 170;
    if (yy + 150 > H - 220) break;
    const s = list[i]!;
    c.drawImage(await icon(s.gift, p), x - 45, yy, 90, 90);
    c.textAlign = 'center';
    c.fillStyle = p.ink;
    c.font = `600 28px ${BODY}`;
    c.fillText(clip(s.name, 10), x, yy + 130);
  }
  return cv;
}

/** 手机上调系统分享（带图片文件），不支持就下载 */
export async function shareCanvas(cv: HTMLCanvasElement, filename: string, text: string): Promise<'shared' | 'downloaded' | 'canceled'> {
  const blob: Blob | null = await new Promise((r) => cv.toBlob(r, 'image/png'));
  if (!blob) throw new Error('no_image');
  const file = new File([blob], filename, { type: 'image/png' });
  const nav = navigator as Omit<Navigator, "share" | "canShare"> & { share?: Navigator["share"]; canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], text });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'canceled';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return 'downloaded';
}

/** 按钮文字：能分享图片文件的设备写 Share，否则 Download */
export function canShareFiles(): boolean {
  try {
    const nav = navigator as Omit<Navigator, "share" | "canShare"> & { share?: Navigator["share"]; canShare?: (d: ShareData) => boolean };
    return !!(nav.share && nav.canShare && nav.canShare({ files: [new File([new Blob(['x'])], 'x.png', { type: 'image/png' })] }));
  } catch {
    return false;
  }
}
