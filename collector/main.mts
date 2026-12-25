import { Collector, POLL_MS } from "./collector.mts";
import { readConfig } from "./config.mts";
import { probeNotify } from "./readers.mts";
import { serve } from "./server.mts";

/**
 * node collector/main.mts            serve
 * node collector/main.mts --once     read everything once and print counts. 0: all read, 1: something is not visible.
 * node collector/main.mts --probe    print the field names of the two Notify answers, without values.
 */
async function main(mode: string | undefined): Promise<void> {
  const config = readConfig(process.env);
  if (mode === "--probe") {
    if (!config.targets.notify) throw new Error("NOTIFY_URL is not set");
    console.log(JSON.stringify(await probeNotify(config.targets.notify, config.notifyTools), null, 2));
    return;
  }
  if (mode === "--once") {
    const collector = new Collector({ ...config, stateFile: null });
    await collector.cycle();
    const { nodes, links } = JSON.parse(collector.documents!.status) as { nodes: { id: string; state: string }[]; links: unknown[] };
    const groups = Map.groupBy(nodes, (n) => n.id.split("/").slice(0, 2).join("/"));
    for (const [group, rows] of groups) console.log(`${group}: ${rows.length}, blocked ${rows.filter((r) => r.state === "blocked").length}`);
    console.log(`links: ${links.length}`);
    for (const { name, trouble } of collector.problems) console.log(`NOT READ ${name}: ${trouble}`);
    // A missing permission is no failure of the collector, so it does not change the exit code.
    for (const { id, state, scope, readAt } of collector.sights) {
      console.log(`archestra ${id}: ${state}${scope ? ` scope=${scope}` : ""}${readAt ? ` readAt=${readAt}` : ""}`);
    }
    if (collector.sources.length === 0) console.log("NOT READ: no source is set");
    process.exitCode = collector.problems.length || collector.sources.length === 0 ? 1 : 0;
    return;
  }
  if (mode !== undefined) throw new Error("unknown option");

  const collector = new Collector(config);
  const server = serve(collector, config.readKey);
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(config.port, config.host, resolve));
  console.error(`[collector] listening, ${collector.sources.length} sources`);
  const stop = () => {
    server.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop).on("SIGINT", stop);
  for (;;) {
    const started = Date.now();
    await collector.cycle();
    await new Promise((resolve) => setTimeout(resolve, Math.max(5000, POLL_MS - (Date.now() - started))));
  }
}

main(process.argv[2]).catch((error: Error) => {
  console.error(`[collector] cannot run: ${error.message}`);
  process.exit(1);
});
