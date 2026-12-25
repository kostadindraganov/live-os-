import "server-only";
import { resolve } from "node:path";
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
    // On Coolify this must be a file under /data, the persistent volume. Anywhere else every deploy signs him out.
    console.info(`[live-os] sessions are kept in ${resolve(env().LIVEOS_DB_PATH)}`);
  } catch (error) {
    console.error(`[live-os] cannot start: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(1);
  }
}
