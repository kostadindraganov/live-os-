import { ZodError } from "zod";
import type { SourceHealth } from "@/lib/contract";
import { UnusablePayload } from "./keepers";

/** The browser asks every 30 s. Several open tabs share one upstream request. */
export const CACHE_MS = 20_000;

interface Sink {
  generatedAt: string | null;
  rejected: number;
  /** true only when a new document was accepted. */
  ingest(payload: unknown): boolean;
}

/** One upstream document: cached, never requested twice in parallel, last good answer kept. */
export class Poller {
  private checkedAt = -Infinity;
  private inFlight: Promise<void> | null = null;
  private state: SourceHealth["state"];
  /** The newest thing the source said was unusable. Only a new, usable document clears this. */
  private unusable = false;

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

  /** `maxAge` 0 asks again now, for a moment when a 20 second old answer is not good enough. */
  async refresh(maxAge = CACHE_MS): Promise<void> {
    if (!this.load || Date.now() - this.checkedAt < maxAge) return;
    this.inFlight ??= this.run(this.load).finally(() => (this.inFlight = null));
    await this.inFlight;
  }

  private async run(load: () => Promise<unknown>): Promise<void> {
    try {
      // A repeat of an older document proves contact, not that the unreadable one after it is resolved.
      if (this.sink.ingest(await load())) this.unusable = false;
      this.state = this.unusable ? "invalid" : "ok";
      if (this.sink.rejected > 0) {
        console.warn(`[live-os] ${this.name}: ${this.sink.rejected} rows do not match the contract`);
      }
    } catch (error) {
      const answered = error instanceof UnusablePayload || error instanceof ZodError;
      if (answered) this.unusable = true;
      this.state = answered ? "invalid" : "failing";
      // The error name only: messages may quote the address or the payload.
      console.error(`[live-os] ${this.name}: refresh failed (${error instanceof Error ? error.name : "unknown"})`);
    } finally {
      this.checkedAt = Date.now();
    }
  }
}
