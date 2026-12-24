/** Calls this plugin's RPC from the content script, which has no React hooks. */
export async function callRpc(method: string, body: unknown, signal: AbortSignal, fallback: string): Promise<unknown> {
  const response = await fetch(`/api/v1/plugins/inline-vis-wide/rpc/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const envelope = await response.json().catch(() => ({}));
  if (!response.ok || envelope.ok !== true) throw new Error(envelope.error?.message ?? fallback);
  return envelope.result;
}
