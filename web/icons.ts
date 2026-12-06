// 48 件礼物的图标（web/icons/<id>.svg，设计师画的），打包时由 scripts/build-web.ts 内联进 script.js。
// 线条是 currentColor，填色是 var(--pp-red / --pp-gold / --pp-panel, 回退色)，页面在根上按主题设这三个变量。
import ICONS from 'virtual:icons';

/** 包着的礼物统一用一个礼盒（红盒金丝带），不逐件画 */
export const WRAPPED =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" aria-hidden="true"><rect x="12" y="26" width="40" height="28" rx="4" fill="var(--pp-red,#b8232f)" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><rect x="9" y="18" width="46" height="10" rx="3" fill="var(--pp-red,#b8232f)" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M28 18h8v36h-8z" fill="var(--pp-gold,#e2a52b)" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M32 18c-4-8-14-10-14-3s10 3 14 3c4 0 14 4 14-3s-10-5-14 3z" fill="var(--pp-gold,#e2a52b)" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>';

export function iconSvg(type: string | null | undefined): string {
  return (type && ICONS[type]) || WRAPPED;
}

export const hasIcon = (type: string): boolean => Object.prototype.hasOwnProperty.call(ICONS, type);

/** 画进 canvas 前：把 CSS 变量和 currentColor 换成当前主题的实际颜色 */
export function iconForCanvas(type: string | null | undefined, c: { ink: string; red: string; gold: string; panel: string }): string {
  return iconSvg(type)
    .replace(/var\(--pp-red,[^)]*\)/g, c.red)
    .replace(/var\(--pp-gold,[^)]*\)/g, c.gold)
    .replace(/var\(--pp-panel,[^)]*\)/g, c.panel)
    .replace(/currentColor/g, c.ink);
}
