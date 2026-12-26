/** Private hops of the installed Factory Ops profile, never caller-provided destinations. */
import type { IncomingMessage } from "node:http";

export const BOARD_API = "http://127.0.0.1:8792";
export const DISPATCH_URL = "http://127.0.0.1:8790/repair-dispatch";
export const REVIEW_ORIGIN = "http://127.0.0.1:8791";

/** checkService also validates the transport and credential. A raw API root is not an MCP gateway. */
export function mcpGateway(url: string) {
  const { origin, pathname } = new URL(url);
  return url === origin + pathname && /^\/v1\/mcp\/[a-z0-9][a-z0-9_-]{0,127}$/i.test(pathname);
}

/** The two loopback services receive small, length-delimited JSON documents, never streams. */
export async function localJson(req: IncomingMessage): Promise<{ error: number } | { value: unknown }> {
  if (req.headersDistinct["content-type"]?.length !== 1 || req.headers["content-encoding"] !== undefined ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")) return { error: 415 };
  const length = Number(req.headers["content-length"]);
  if (!Number.isSafeInteger(length) || length < 1 || length > 32768 || req.headers["transfer-encoding"]) return { error: 413 };
  const chunks: Buffer[] = [];
  try {
    for await (const part of req) chunks.push(part);
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    return { value: JSON.parse(json) };
  } catch { return { error: 400 }; }
}
