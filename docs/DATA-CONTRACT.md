# Data contract, version 1

Live OS reads two JSON documents. Both are plain `GET` requests with `Authorization: Bearer <read-only key>`.
Live OS never writes to them. A third one, for approvals, is in [APPROVALS.md](APPROVALS.md).

This format belongs to Live OS. It is **not** the native format of Archestra or Notify. The program in
[`collector/`](../collector/README.md) runs on ops-scripts and serves it, so the site needs only one read-only key.

| Setting | Document |
|---|---|
| `ARCHESTRA_STATUS_URL` + `ARCHESTRA_READ_KEY` | Status snapshot |
| `NOTIFY_FEED_URL` + `NOTIFY_READ_KEY` | Channel feed |

Limits: 8 seconds, 4 MB, no redirects. `https`, or `http` only on a private or Tailscale address.
Live OS asks at most once every 20 seconds, and only while someone has the site open.

## Status snapshot

```json
{
  "version": 1,
  "generatedAt": "2026-12-25T10:00:00Z",
  "nodes": [
    { "id": "archestra", "label": "Archestra", "kind": "system", "state": "ok", "active": true, "observedAt": "2026-12-25T09:59:52Z" },
    { "id": "mcp/github", "parentId": "archestra", "label": "GitHub", "kind": "mcp", "state": "blocked",
      "blockedReason": "Ключът е изтекъл.", "observedAt": "2026-12-25T09:59:52Z", "toolsCount": 41, "scope": "org",
      "lastUsedAt": "2026-12-25T09:40:00Z" }
  ],
  "links": [{ "from": "archestra", "to": "brain", "active": true }]
}
```

| Field | Needed | Meaning |
|---|---|---|
| `id` | yes | Stable for the life of the item. Letters, digits and `. _ : / -`, up to 120. |
| `parentId` | no | The item it sits under. Missing or unknown puts it at the top level of the map. |
| `label` | yes | Shown name, up to 60 characters. The map shows two lines of it, the details show all. Not needed for the 14 known systems: they keep their own names. |
| `kind` | no | `system` `agent` `bot` `model` `mcp` `client` `script` `service` `host` `store` `skill`. Anything else shows as "Друго". |
| `state` | yes | `ok`, `blocked` (a real problem, red) or `stopped` (off, not a failure for optional systems). CORE stops become blocked except for Nod and OpenMausBot; explicit CORE removal is a failure. |
| `archived` | no | `true` for archived Archestra agents. They remain listed as stopped, but that stop does not contribute to warning counts. |
| `powerGap` | no | Reason only for fresh `power:unknown`: `source` (no current guest inventory), `link` (no current gateway inventory), `name`, `binding`, `ambiguous`, `host` (not confirmed online), `state`, `confirm_start` or `confirm_stop` (awaiting a second reading). No guest IDs, host names or diagnostic payloads. Does not change routing. |
| `power`, `garageId` | no | `running`, `stopped` or `unknown` from the [VM checks](../collector/README.md#2d-garage). Unknown power does not move a node. Only the linked stopped representative with `garageId === id` counts. Companions use its ID. |
| `observedAt` | yes | **When this item was really checked**, not when the file was written. Older than 3 minutes shows as "Неизвестно". |
| `active` | no | `true` only if there was real traffic since the last snapshot. Drives the cobalt colour and the pulse. |
| `factory` | no | Coding building or worker: `codeden`, `marshal` or `unassigned`. See [collector mapping](../collector/README.md#coding-agents). |
| `codingType` | no | A coding worker's group inside its factory, e.g. `Claude Code` or `Codex`, up to 40 characters. Not a second monitored node. |
| `busy`, `catalogOnly` | no | Processes or catalogue membership do not prove work. |
| `machine`, `machineByFactory`, `lastWorkAt` | no | Unverified machine label (or the exact CodeDen mapping, marked by `machineByFactory`) and latest confirmed call/session. Only the latter proves work within five minutes. |
| `gatewayName`, `gatewayAmbiguous`, `profileToolsCount` | no | Public gateway slug or display name, never the internal join key. `toolsCount` is the dedicated gateway's assignment count when joined; a different profile count is kept separately. A shared or conflicting identity is marked ambiguous. |
| `codingDay`, `codingDayGap` | no | Individually attributable `requests`, `sessions`, `toolCalls`, `failedRequests`, `totalTokens`, `billedCost` and `subscriptionCost` from the 24h window. Missing is not zero. Gap: read failure, `partial`, `ambiguous` or `unattributed`. |
| `codingLog`, `codingLogGap` | no | `calls`, `failed` and `unclear` among the latest 100 visible journal rows. Not daily totals. Gap: read failure, `own` or `unknown` log scope. |
| `codingAccess` | no | Checked `at`; `toolsCount`, `skillsCount`, up to 60 public MCP names (`mcp`) and skill names (`skills`), `allSkills` for automatic access. `skillsGap` and `mcpGap` are independent. Read failures use only `denied`, `unreachable`, `unreadable`; MCP names can be `partial`. No settings, tool arguments, credential values or local inventory. |
| `failed` | no | With `active`: at least one of those uses ended in an error. Its stream is red. Also allowed in `links`. |
| `issues` | no | Number of small errors that did not stop it. Grey count. |
| `blockedReason`, `about` | no | Plain Bulgarian, up to 400 characters. |
| `exitCode`, `nextRunAt` | no | Scripts only: exit code of the last finished run (0 to 255) and when the next one is due. `lastUsedAt` is the last start. |
| `stats` | no | Up to 12 `{label, value}` plain numbers for the detail panel. Never secrets. |
| `toolsCount`, `scope`, `lastUsedAt` | no | Shown in the details, and for MCP servers on the map. For agents send only an explicit `toolsCount`, not a list. Zero is a measurement; omission is unknown. Node `scope`: `org`, `team`, `personal`, or your own words. |

Known system ids: `archestra` `brain` `ninerouter` `register` `corpus` `omnigraph` `baalda` `trueforge` `nod` `openmausbot`
`ops-scripts` `coolify` `proxmox` `vault`. `vault` is hidden by default. Only its public health summary can be shown by choice. The others show "Не е свързано" on the map until first reported.
`corpus` is the factory's database and is shown as "База DuckDB / Corpus". `baalda` holds the shared notes and dashboards.

- **Профил → Настройки → Карта** opens directly on the map checkboxes. The separate **Табло** tab is for the score strip and refresh interval. Only the signed-in owner can change the map, via same-origin, CSRF-protected `POST /api/map-visibility` (`{nodeId, visible}` or `{reset:true}`). SQLite stores owner, live/mock mode and stable ID, never a session ID or client-supplied owner. `mapChoice`, `mapHidden` and `mapExtras` are site-generated, not collector fields.
- **Visibility and health are separate.** Archestra, Brain, Register, Corpus, OmniGraph, Coolify and Proxmox are pinned. Nod, OpenMausBot, Baalda, 9Router and ops-scripts can be hidden manually but keep their operational CORE protection. Other map nodes and the garage pin (`garage`) default on. The vault is still opt-in. A missing known station (QM, TrueForge or a factory/coder icon) has a preference marked `При свързване`, never a fabricated measurement or map building.
- **Hiding** removes a pin, building, MCP unit or agent figure from the drawing, not from telemetry, alarms, details or search. Hiding a stopped building removes it from the garage count; re-enabling it cannot start its machine. Hiding the garage itself does not move its contents. A figure's checkbox changes the figures and counts on the map only, not the full roster.
- **MCP servers** (`kind: "mcp"`, `parentId: "archestra"`) stand on the map, on a road from Archestra. Stopped ones come first.
- **New items appear by themselves.** Send them once and they are on the map. New entries default to checked. The grid extends beyond the original 12 slots without displacing the fixed systems or the factory row.
- **Coding agents** are `kind: "agent"` with `parentId: "factory/codeden"`, `"factory/marshal"` or `"factory/unassigned"`. Their `kind: "system"` parent has the same `factory` tag. The first two are separate factories. The last ID is the single **Кодери по машини** icon; `N общо · M работят` counts only workers outside factories. A dedicated row holds kokimoto-SF, Кодери по машини and Kokimoto Factory in that order, including on a phone. Parking one does not move its neighbours. The **Кодиращи агенти** filter includes all, even parked or hidden buildings. A factory has one link from Archestra, never a second agent under Archestra. Count its worst state on the map, not as another incident. `lastUsedAt` here measures activity **through Archestra** only.
- **`generatedAt` must grow** with every snapshot. An equal or older one is ignored, and does not count as fresh data.
- **Times ahead of the server clock** by more than 2 minutes are refused: the whole document for `generatedAt`,
  one row for `observedAt`. The same goes for an `observedAt` more than 2 minutes after its own `generatedAt`. What was
  refused stays refused, however often it is sent again: send a new check with a correct time. The last good state stays
  and ages. Keep NTP running on ops-scripts.
- **Removed items** disappear immediately on an explicit removal or after 3 newer clean snapshots without them (one for stopped items). CORE stays visible.
- **One bad row** is refused, and the site says how many. The rest is used. If the row has a usable `id`, that item
  keeps its last good state and ages. A bad row never counts as a removal. Send no `null`: leave the field out.
- **Nothing readable**, or a bad envelope, keeps the previous state and shows "Данните от източника не се четат".
- **Scripts** (`kind: "script"`) are also listed in Скриптове. Exit code 10 means the script worked and found a problem:
  send `state: "ok"` with `issues: 1`. Any other failure is `blocked`. Without `lastUsedAt` a script is "Неизвестно": send it only
  after a finished run.
- **Storage details:** the separate `storage` section is read by the signed-in [storage endpoint](STORAGE.md). For Baalda, only the vault and folder tree in `nodes` and its direct counts are used. Never send note titles, filenames, document IDs, content, secret values or raw tool responses.
- **Vault system row:** health and the numeric count only. Everything under it is dropped from the map and chat. This row is complete:

  ```json
  { "id": "vault", "state": "ok", "observedAt": "2026-12-25T09:59:52Z" }
  ```

### The parts of Archestra that need a permission of their own

Two more lists may stand next to `nodes`. A document without them is fine: the site then says that the collector does not send them yet.
A bad row in them is counted apart, and never makes the map doubtful.

```json
{
  "version": 1,
  "generatedAt": "2026-12-25T10:00:30Z",
  "nodes": [{ "id": "archestra", "state": "ok", "observedAt": "2026-12-25T10:00:00Z" }],
  "sights": [
    { "id": "guardrails", "state": "own", "scope": "own", "readAt": "2026-12-25T10:00:00Z" },
    { "id": "limits", "state": "ok", "readAt": "2026-12-25T10:00:00Z", "facts": [{ "label": "Лимити", "value": "4" }] },
    { "id": "usage", "state": "denied" }
  ],
  "events": [
    { "id": "consult/7d1f", "from": "guardrails", "at": "2026-12-25T09:58:00Z", "who": "Researcher", "nodeId": "archestra/agent/researcher",
      "what": "Проверка от delete-guard", "result": "blocked", "why": "Правилата спряха действието." }
  ]
}
```

- `sights`, up to 20. `id`: `skills` `actions` `guardrails` `limits` `usage`. `state`: `ok`, `own` (only the rows of the asking key, so silence
  proves nothing), `denied`, `unreachable`, `unreadable`, `pending`. `readAt` is the last real reading.
  For `actions` and `guardrails`, `scope` is `admin`, `own` or `unknown`. `state: ok` with `scope: unknown` means the data was read but
  the user permissions lookup did not establish coverage. The site treats `ok` without scope the same way. Never infer access from row count.
  Failed reads do not advance `readAt` or reuse scope from a previous poll.
- `events`, up to 300. `from`: `actions` or `guardrails`. `result`: `blocked`, `suspicious`, `failed`, `unclear`, `allowed`. The site shows the
  first two, and the rest behind "Покажи всичко". Never send the arguments or the answer of a call.

## Channel feed

```json
{
  "version": 1,
  "generatedAt": "2026-12-25T10:00:00Z",
  "items": [
    { "id": "alarm-812", "channel": "alerts", "level": "blocked", "title": "Researcher спря",
      "body": "Липсва достъп до търсенето.\nЗадачата чака.", "source": "Archestra",
      "nodeId": "archestra/agent/researcher", "occurredAt": "2026-12-25T09:58:00Z" }
  ]
}
```

| Field | Needed | Meaning |
|---|---|---|
| `channel` | yes | `alerts` (Аларми), `reports` (Доклади), `learning` (Учене), `scripts` (Скриптове), `diagnostics` (Диагностика) |
| `level` | no | `info`, `attention`, or `blocked`. Only `blocked` is red. |
| `title`, `source`, `occurredAt`, `id` | yes | Title up to 200 characters. |
| `body` | no | Plain text, up to 4000 characters. Line breaks are kept. No HTML or Markdown. |
| `nodeId` | no | Adds a link to that item on the map. |

The same rules hold for `generatedAt`: only a newer list replaces the shown one, so an empty list clears a channel only
if it is newer. Rebuild the document at least every 3 minutes, even without new messages, or the channel says that no
new data is coming.

The same message sent again (same channel, source, level, title and body) is shown once, with its newest time and a count.

Send the newest items. Each channel shows its latest 100, from at most 1000 in the document.

## Secrets

Do not send any, not even inside an `id`. As a last defence Live OS drops every field not listed here and hides text that looks like a key,
token or password. It is deliberately broad: a name of 16 or more characters after
`archestra-`, `re-`, `sk-` and similar prefixes is hidden too, so give agents a readable `label`. The filter catches common shapes only, so it is not a reason to send unchecked logs.
