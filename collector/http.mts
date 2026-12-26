const TIMEOUT_MS = 10_000;
const MAX_BYTES = 16 * 1024 * 1024;

/**
 * unreachable: nothing usable answered at that address. denied: it works, but refuses our key.
 * unreadable: it answered with something this program does not understand.
 */
export type Trouble = "unreachable" | "denied" | "unreadable";

/** Messages here are written by us. An answer's own text never gets in: it may hold a secret. */
export class ReadError extends Error {
  readonly trouble: Trouble;
  readonly status?: number;

  constructor(trouble: Trouble, message: string, status?: number) {
    super(message);
    this.trouble = trouble;
    this.status = status;
  }
}

export async function request(url: string, headers: Record<string, string>, body?: unknown, limit = MAX_BYTES, signal?: AbortSignal): Promise<{ text: string; headers: Headers }> {
  let response: Response;
  const chunks: Uint8Array[] = [];
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual", // the key must not follow a redirect to another host
      signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > limit) throw new ReadError("unreadable", "answer is too large");
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof ReadError) throw error;
    throw new ReadError("unreachable", (error as Error).name === "TimeoutError" ? "no answer in time" : "no connection");
  }
  const { status } = response;
  if (status === 401 || status === 403) throw new ReadError("denied", `answered ${status}`);
  // Our probe proxy heard a "no" from 9Router. A refusal is not a route that is down.
  if (status === 502 && response.headers.get("x-liveos-upstream") === "refused") throw new ReadError("denied", "refused behind the probe proxy");
  if (status >= 500) throw new ReadError("unreachable", `answered ${status}`, status);
  if (!response.ok) throw new ReadError("unreadable", `answered ${status}`);
  return { text: Buffer.concat(chunks).toString("utf8"), headers: response.headers };
}

export function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ReadError("unreadable", "answer is not JSON");
  }
}

export const getJson = async (url: string, headers: Record<string, string>, signal?: AbortSignal) =>
  parse((await request(url, headers, undefined, MAX_BYTES, signal)).text);
