/**
 * 本机后备：和云端同一份结算代码。用 launchd 每小时跑一次 `node settle/local.ts`。
 * 云端 2 小时内跑过（pilfer/ops-last-run 里的 worker_at）就直接退出；超过 2 小时才接手，并发告警「云端结算停了，本机在顶」。
 * 环境变量：GEFEISITES_MCP_TOKEN（本机已有的引擎令牌）、PILFER_ENGINE 或 GEFEISITES_ENGINE（引擎地址，必填）、
 * PILFER_SITE（默认 pilferparty.com）、ALERT_URL（可选）、PILFER_FORCE=1（不看心跳，强制跑一次）。
 */
import { engineAdapter } from './adapter.ts';
import { alerter } from './alert.ts';
import { mcpClient } from './engine.ts';
import { COLLECTION, HEARTBEAT_KEY, runSettlement } from './run.ts';

const UA = 'pilferparty-settle/1.0 (local)';
const STALE_MS = 2 * 3_600_000;

async function main() {
  const token = process.env.GEFEISITES_MCP_TOKEN?.trim();
  if (!token) throw new Error('没有 GEFEISITES_MCP_TOKEN');
  const engine = (process.env.PILFER_ENGINE || process.env.GEFEISITES_ENGINE)?.trim();
  if (!engine) throw new Error('没有引擎地址：设 PILFER_ENGINE 或 GEFEISITES_ENGINE');
  const site = process.env.PILFER_SITE || 'pilferparty.com';
  const now = Date.now();
  const ad = engineAdapter(mcpClient({ engine, token, userAgent: UA }), site);
  const beat = await ad.getData<{ worker_at?: number }>(COLLECTION, HEARTBEAT_KEY);
  const workerAt = beat?.worker_at ?? 0;
  if (process.env.PILFER_FORCE !== '1' && now - workerAt < STALE_MS) {
    console.log(`云端 ${Math.round((now - workerAt) / 60000)} 分钟前跑过，本机不接手`);
    return;
  }
  const alert = alerter(process.env.ALERT_URL, UA);
  await alert?.({ site, by: 'local', kind: 'fallback_active', summary: `云端结算${workerAt ? `上次在 ${new Date(workerAt).toISOString()}` : '从没跑过'}，本机在顶`, at: new Date(now).toISOString() }).catch((e) =>
    console.error(String(e))
  );
  const r = await runSettlement(ad, { site, now, by: 'local', budget: 1000, alert });
  console.log(JSON.stringify({ collected: r.collected, settled: r.settled, deferred: r.deferred, failures: r.failures, alerted: r.alerted }, null, 2));
  if (r.failures.some((f) => f.table)) process.exitCode = 1;
}

main().catch((e) => {
  console.error(String((e as Error).message ?? e));
  process.exitCode = 1;
});
