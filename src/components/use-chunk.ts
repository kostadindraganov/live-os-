import { useEffect, useState } from "react";

/**
 * A part of the page that is downloaded when it is first needed, so the map opens light.
 * A failed download is a state with a way out, not a broken page. Each `retry` really asks again.
 */
export function useChunk<T>(load: () => Promise<T>, wanted: boolean, timeoutMs?: number): { part: T | null; failed: boolean; retry: () => void } {
  const [part, setPart] = useState<{ value: T } | null>(null);
  const [failedAt, setFailedAt] = useState(-1);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted || part) return;
    let current = true;
    // A slow request may still resolve; a retry cancels its right to update the panel.
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => { if (current) setFailedAt(attempt); }, timeoutMs);
    load().then((value) => { if (current) setPart({ value }); }, () => { if (current) setFailedAt(attempt); })
      .finally(() => clearTimeout(timer));
    return () => { current = false; clearTimeout(timer); };
  }, [wanted, part, attempt, load, timeoutMs]);
  return { part: part?.value ?? null, failed: !part && failedAt === attempt, retry: () => setAttempt(attempt + 1) };
}
