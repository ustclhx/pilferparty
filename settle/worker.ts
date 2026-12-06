/**
 * Pilfer Party 每晚结算 Worker：Cron 每 5 分钟跑一次，每次先收记录，再结「桌子当地已过半夜、那天还没结」的桌，
 * 单次对外请求不超过 BUDGET，结不完的下一次接着结。逻辑在 run.ts，规则在 game/settle.ts。
 */
import { engineAdapter } from './adapter.ts';
import { alerter } from './alert.ts';
import { mcpClient } from './engine.ts';
import { DEFAULT_BUDGET, runSettlement } from './run.ts';

export interface Env {
  /** 引擎地址（secret） */
  ENGINE: string;
  /** 站点域名（vars） */
  SITE: string;
  /** 每次运行对外请求的上限（vars，可选，默认 45；Workers 免费版每次 50） */
  BUDGET?: string;
  /** 只限这个站的引擎 MCP 令牌（secret） */
  ENGINE_TOKEN: string;
  /** 告警接收地址（secret，可选） */
  ALERT_URL?: string;
}

interface ScheduledController {
  scheduledTime: number;
  cron: string;
}

interface ExecutionContext {
  waitUntil(p: Promise<unknown>): void;
}

const UA = 'pilferparty-settle/1.0 (worker)';

export async function runOnce(env: Env, now: number) {
  const call = mcpClient({ engine: env.ENGINE, token: env.ENGINE_TOKEN, userAgent: UA });
  const alert = alerter(env.ALERT_URL, UA);
  try {
    return await runSettlement(engineAdapter(call, env.SITE), { site: env.SITE, now, by: 'worker', budget: Number(env.BUDGET) || DEFAULT_BUDGET, alert });
  } catch (e) {
    // 读写引擎整个失败（令牌失效、引擎挂了）：存不了节流记录，只在每小时第一次运行（整点那次）报，做到一小时最多一条
    if (new Date(now).getUTCMinutes() < 5) {
      await alert?.({ site: env.SITE, by: 'worker', kind: 'engine', summary: String((e as Error).message ?? e).slice(0, 500), at: new Date(now).toISOString() }).catch(() => {});
    }
    throw e;
  }
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      runOnce(env, Date.now()).then((r) =>
        console.log(JSON.stringify({ cron: controller.cron, collected: r.collected, settled: r.settled.length, deferred: r.deferred, requests: r.requests, failures: r.failures.length, alerted: r.alerted }))
      )
    );
  },
};
