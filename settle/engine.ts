/**
 * 调建站引擎的 MCP 接口：POST ${engine}/mcp，JSON-RPC tools/call，Bearer 令牌。
 * 和 gefeisites-sites/scripts/lib/mcp.ts 同一个写法；Workers 和 Node 都用全局 fetch。
 */

export type ToolCall = <T = unknown>(name: string, args: Record<string, unknown>) => Promise<T>;

export class EngineError extends Error {
  /** 引擎报错码（比如 not_found）；网络 / HTTP 错误是 http */
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface EngineOptions {
  engine: string;
  token: string;
  /** Cloudflare 会拦默认的脚本 UA，要换一个 */
  userAgent: string;
  fetch?: typeof fetch;
}

export function mcpClient(o: EngineOptions): ToolCall {
  const f = o.fetch ?? fetch;
  let seq = 0;
  return async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const res = await f(`${o.engine.replace(/\/+$/, '')}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${o.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'user-agent': o.userAgent,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: { name, arguments: args } }),
    });
    if (!res.ok) throw new EngineError('http', `${name}: HTTP ${res.status}`);
    const j = (await res.json()) as { error?: { message: string }; result?: { isError?: boolean; content?: { type: string; text: string }[] } };
    if (j.error) throw new EngineError('rpc', `${name}: ${j.error.message}`);
    const text = (j.result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    if (j.result?.isError) {
      // 引擎的报错文字是「code: 说明」
      const m = /^([a-z_]+):/.exec(text);
      throw new EngineError(m ? m[1]! : 'tool', `${name}: ${text.slice(0, 300)}`);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  };
}
