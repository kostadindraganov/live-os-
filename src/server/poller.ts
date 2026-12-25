import { ZodError } from "zod";
import type { SourceHealth } from "@/lib/contract";
import { UnusablePayload } from "./keepers";

/** The browser asks every 30 s. Several open tabs share one upstream request. */
export const CACHE_MS = 20_000;

interface Sink {
  generatedAt: string | null;
  rejected: number;
  ingest(payload: unknown): void;
}

/** One upstream document: cached, never requested twice in parallel, last good answer kept. */
export class Poller {
  private checkedAt = -Infinity;
  private inFlight: Promise<void> | null = null;
  private state: SourceHealth["state"];

  constructor(
    private readonly name: string,
    private readonly load: (() => Promise<unknown>) | null,
    private readonly sink: Sink,
  ) {
    this.state = load ? "failing" : "not_configured";
  }

  get health(): SourceHealth {
    return { state: this.state, generatedAt: this.sink.generatedAt, rejected: this.sink.rejected };
  }

  async refresh(): Promise<void> {
    if (!this.load || Date.now() - this.checkedAt < CACHE_MS) return;
    this.inFlight ??= this.run(this.load).finally(() => (this.inFlight = null));
    await this.inFlight;
  }

  private async run(load: () => Promise<unknown>): Promise<void> {
    try {
      this.sink.ingest(await load());
      this.state = "ok";
      if (this.sink.rejected > 0) {
        console.warn(`[live-os] ${this.name}: ${this.sink.rejected} rows do not match the contract`);
      }
    } catch (error) {
      this.state = error instanceof UnusablePayload || error instanceof ZodError ? "invalid" : "failing";
      // The error name only: messages may quote the address or the payload.
      console.error(`[live-os] ${this.name}: refresh failed (${error instanceof Error ? error.name : "unknown"})`);
    } finally {
      this.checkedAt = Date.now();
    }
  }
}
