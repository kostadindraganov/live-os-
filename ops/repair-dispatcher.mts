/** Private worker for the relay. The existing Jarvis handler owns authentication and durable single-use claims. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { jarvisDispatch, type Review } from "./jarvis-dispatch.mts";
import { assign, checkReport, checkRoutes, notifyOperator, readRoutes, verifyTask, type Routes } from "./repair-archestra.mts";

const REPORT_LIMIT = 15 * 60_000;
interface Row { incident: string; body: string; phase: string; started: number; endpoint: string | null; run: string | null }

export function dispatcher(db: DatabaseSync, receive: string, routes: Routes) {
  checkRoutes(routes, receive);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS handoffs (
      incident TEXT PRIMARY KEY REFERENCES repair_claims(incident), body TEXT NOT NULL,
      message TEXT NOT NULL UNIQUE, endpoint TEXT, run TEXT, phase TEXT NOT NULL,
      started INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0
    ) STRICT;`);

  async function deliver(job: Review) {
    const service = job.owner === "Kostadin" ? null : routes.review[job.owner];
    const message = randomUUID();
    // Record the exact outbound identity before I/O. No retries of SendMessage or of a possibly delivered notification.
    db.prepare("INSERT INTO handoffs(incident,body,message,endpoint,phase,started) VALUES(?,?,?,?,'sending',?)")
      .run(job.incident, JSON.stringify(job), message, service?.url ?? null, Date.now());
    await verifyTask(routes.verify, job);
    let run = null;
    if (service) run = await assign(service, job, message);
    else await notifyOperator(routes, job, "approval");
    db.prepare("UPDATE handoffs SET run=?, phase=? WHERE incident=? AND phase='sending'")
      .run(run, service ? "running" : "approval", job.incident);
  }

  const server = createServer({ requestTimeout: 10_000, maxHeaderSize: 8192 }, jarvisDispatch(db, receive, {
    review: deliver,
    holdForOwner: deliver,
    async receipt(incident) {
      const row = db.prepare("SELECT body, run, phase FROM handoffs WHERE incident=?").get(incident);
      if (!row || (!row.run && row.phase !== "approval")) return null;
      return { ...JSON.parse(String(row.body)), accepted: true, approvalPending: row.phase === "approval" };
    },
  }, { allowLegacy: true }));

  /** Inspect only known runs. An absent report is an alarm, never a successful repair or a second start. */
  async function inspect(now = Date.now()) {
    const rows = db.prepare(`SELECT * FROM handoffs WHERE (phase='sending' AND started<?) OR phase='running'
      ORDER BY checked, started LIMIT 12`).all(now - 60_000) as unknown as Row[];
    for (const row of rows) {
      const job = JSON.parse(row.body) as Review;
      const service = job.owner === "Kostadin" ? null : routes.review[job.owner];
      let phase = "uncertain";
      if (row.run) {
        phase = service && service.url === row.endpoint ? await checkReport(service, job, row.run).catch(() => "running") : "missing";
        if (phase === "running" && now - row.started > REPORT_LIMIT) phase = "missing";
      }
      if (!db.prepare("UPDATE handoffs SET phase=?, checked=? WHERE incident=? AND phase=?")
        .run(phase, now, row.incident, row.phase).changes) continue;
      if (phase !== "uncertain" && phase !== "missing") continue;
      // Never replay an ambiguous owner notification. Diagnostics contain no response or credential.
      console.error(`[repair-dispatch] ${phase} #${job.number}`);
      if (job.owner !== "Kostadin") await notifyOperator(routes, job, phase === "missing" ? "report" : "uncertain")
        .catch(() => console.error(`[repair-dispatch] alert unconfirmed #${job.number}`));
    }
  }
  return { server, inspect };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { REPAIR_DISPATCH_STORE: store, REPAIR_DISPATCH_FILE: incoming, REPAIR_DISPATCH_PORT: port = "8790" } = process.env;
  if (port !== "8790" || !store?.startsWith("/") || store !== `${process.env.STATE_DIRECTORY}/dispatch.sqlite` || !incoming?.startsWith("/"))
    throw Error("Private dispatcher port, database and credential required");
  process.umask(0o077);
  const { server, inspect } = dispatcher(new DatabaseSync(store), readFileSync(incoming, "utf8").trim(), readRoutes(process.env));
  server.listen(Number(port), "127.0.0.1");
  const tick = () => void inspect().catch(() => console.error("[repair-dispatch] report check unavailable"))
    .finally(() => setTimeout(tick, 30_000).unref());
  tick();
}
