/** 往 ALERT_URL 发一条 JSON 告警（地址算凭据，只放在 Worker secret / 本机环境变量里） */
export function alerter(url: string | undefined, userAgent: string, f: typeof fetch = fetch) {
  if (!url) return undefined;
  return async (payload: Record<string, unknown>) => {
    const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': userAgent }, body: JSON.stringify(payload) });
    if (!res.ok) throw new Error(`告警发送失败：HTTP ${res.status}`);
  };
}
