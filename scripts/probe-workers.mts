/** --tools lists what the agent may use and sends nothing.
 * Manual operator check on the configured server, never on boot or during a build.
 * One neutral request, no dashboard data. Outputs counts/timing only, never messages, IDs or config.
 */
import { agentTools, askWorkers, RoutingError, workersSettings } from "../src/server/chat/workers.mts";

const settings = workersSettings(process.env);
if (settings && process.argv[2] === "--tools") {
  await agentTools(settings).then((t) => console.log(JSON.stringify(t, null, 2)), () => {
    console.error("The agent could not be read. No request sent.");
    process.exitCode = 1;
  });
} else if (!settings || process.argv[2] !== "--send-one") {
  console.error("No request sent. Configure the dedicated Tier1 chat agent and explicitly pass --tools or --send-one.");
  process.exitCode = 2;
} else {
  try {
    const { metrics, started, method } = await askWorkers(settings, {
      id: crypto.randomUUID(), text: "Without tools or actions, write the numbers from 1 to 100 in words, separated by commas.",
    }, AbortSignal.timeout(90_000));
    const { type, updates, first, last, finished } = metrics;
    console.log(JSON.stringify({
      method, type, updates,
      firstTextMs: first === null ? null : first - started,
      lastUpdateMs: last === null ? null : last - started,
      completedMs: finished - started,
      observed: updates === 0 ? "final-only" : updates > 1 && first !== last && last !== finished ? "incremental" : "inconclusive",
    }));
  } catch (error) {
    console.error(error instanceof RoutingError ? "Tier1 pin or agent card not verified; no submission." : "No verified completion; do not auto-retry.");
    process.exitCode = 1;
  }
}
