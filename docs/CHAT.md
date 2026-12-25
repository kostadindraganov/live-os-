# Live OS chat · operator check

The chat is a panel over every page, opened with the round button. `/chat` stays as an address that opens it. Without its settings the panel says that the chat is not connected. It is off in sample mode and unless **all** settings below are present. Loading the page sends no message. The map does not import the AG-UI runtime.

## What the agent is told

With each question the server adds its own short snapshot of the factory: systems, problems with their reasons, what has no fresh data, and the
latest alarms. The same state is sent once per conversation. "Обясни" on a part with a problem adds that part in detail: reason, times, numbers,
problems inside, messages about it, and stopped actions.

The browser sends only the id of the part (`nodeId`, `explain`). An unknown id is refused with 404 before anything is sent. Text from the systems
travels as JSON, so it cannot begin a line of its own, and the agent is told that it is data. That lowers the risk of planted instructions, it does
not remove it: keep the tools of this agent read-only.

## Check after a deploy (board #207)

1. `node scripts/probe-workers.mts --tools` lists the tools of the agent and sends nothing. Run it from a checkout with the three `ARCHESTRA_WORKERS_*` settings:
   the image does not contain `scripts/`. The same list is on the page of the agent in Archestra. Wanted: `all: false`, `subagents: false` and an empty or read-only list.
   Everything it needs to answer about the factory is in the snapshot. Tools only add risk, because texts from the systems reach this agent.
2. Ask in the chat: „Какво не работи в момента?“ The answer must name the same problems as Диагностика. Then ask about something that is not on the map:
   it must say that it does not know.

## Tasks on the board: not connected

The panel says so, and has no button. Live OS has no way to write to Kaneo. It needs, all of them:

1. a user of its own in the REST adapter (`live-os`), allowed only to propose a task and read its status, with its key in Coolify;
2. the address of the adapter, reachable from the Live OS container;
3. the request and the answer of "propose", with a field for a repeat key, so that pressing twice makes one task, and the status words;
4. which agent answers for which kind of part.

## Before enabling

Use a dedicated in-process Archestra agent and a service account whose model grant is limited to **Workers**, no pool, default selection, auto-routing or alternative combo. Restrict its tools to the intended chat policy. Application preflight is not a substitute for these server-side permissions. Do not use the collector's read key or a personal account.

Configure only in the server's protected environment:

- `ARCHESTRA_WORKERS_URL`: full agent endpoint ending in `/v2/a2a/<agent UUID>`. Use HTTPS; plain HTTP only on a trusted private network.
- `ARCHESTRA_WORKERS_MODEL_ID`: exact pinned Workers model UUID, not its nickname.
- `ARCHESTRA_WORKERS_KEY`: dedicated service account with permission to read this agent's metadata and invoke its A2A endpoint.

Live OS checks `GET /api/agents/:id` on the same origin before sending user text. The agent id, pinned model id, `resolvedLlmModelName` (Workers or Workers combo), agent type and null pool/router/runtime must match. A missing field, mismatched model, unreadable card or redirect stops the request. The browser cannot supply the destination, model, upstream context or tools.

## Measure the actual route

From the source checkout on the trusted runner with Node 24, installed dependencies and the same protected configuration, run `node scripts/probe-workers.mts --send-one`. This deliberately submits **one** non-operational prompt to that agent. It does not send dashboard data (the chat itself does) or print the answer, credentials or identifiers. There is no probe during builds or startup. Do not automatically retry on failure: the task might already exist.

Keep just the resulting summary. `updates` counts non-empty answer updates before the terminal reply, not HTTP chunks, status notifications or keep-alives. `incremental` requires multiple time-separated updates before completion; `final-only` means none were observed on this run; `inconclusive` means one update or buffered delivery. `type: text/event-stream` alone is not evidence of live text. Check through the real proxy before calling streaming verified.

## Protocol and limits

[Archestra A2A](https://archestra.ai/docs/agents/triggers-and-channels/webhook-a2a) advertises streaming on the agent card. We issue one `SendStreamingMessage` or `SendMessage`, never a second upstream submission as a fallback. Archestra [seals the final artifact by replacing previous chunks](https://github.com/archestra-ai/archestra/blob/d3f4082b8fc57b425c8e13a5ae383216318d2fae/platform/backend/src/agents/a2a/a2a-manager.ts#L1446-L1459). Draft text can include private reasoning. The server reports real progress over SSE to [AbstractAgent](https://docs.ag-ui.com/sdk/js/client/abstract-agent), then emits the checked final answer once. No simulated typing, raw frames, tool arguments or automatic approvals.

The existing session, same-origin and CSRF checks guard the POST. One in-flight submission on this single-user process; at most 10 starts/minute, 4,000 input characters, 90 seconds per call. A stop ends the wait, not necessarily the remote task. No local transcript storage: the talk stays while he moves around the site and is gone after a reload. Context handles stay server-side, scoped to the session and tab conversation, for up to 30 minutes of inactivity. Reloading starts fresh and can leave an upstream task running; upstream retention is controlled by Archestra. To disable, remove the chat settings and restart the app. This does not affect the map's monitoring credentials.

## What happens to a refused message

The composer keeps the exact draft on validation, configuration, rate, session, context or Workers preflight refusal. Key-shaped text is refused without echoing it into the transcript. A 403 from the local session gate permits one refresh and one local resubmission of the same turn. A rejection of the second attempt stops there. A new session cannot continue an old context: choose a fresh conversation without losing the draft.

After an upstream POST begins, disconnects are ambiguous. Live OS never resends them or puts them back in the composer. Check Archestra for an interrupted task or a pending decision. The chat itself cannot approve anything. Agent answers support headings, bold and inline code; links and images are inert labels, and HTML is displayed as text.
