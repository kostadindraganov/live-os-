import "server-only";
import { db } from "./db";
import { env } from "./env";

/**
 * Stops the server when settings are wrong or sessions cannot be stored. One that
 * cannot sign anyone in must not pass the health check and replace a working one.
 * Next.js would log a thrown error and keep answering 500, so this exits by itself.
 */
export function checkStartup(): void {
  try {
    env();
    db();
  } catch (error) {
    console.error(`[live-os] cannot start: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(1);
  }
}
