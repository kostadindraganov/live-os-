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
| `kind` | no | `system` `agent` `bot` `model` `mcp` `client` `script` `service` `host` `store`. Anything else shows as "Друго". |
| `state` | yes | `ok`, `blocked` (a real problem, red) or `stopped` (stopped, neutral statistic, never red). Never send "unknown": Live OS works it out from `observedAt`. |
| `observedAt` | yes | **When this item was really checked**, not when the file was written. Older than 3 minutes shows as "Неизвестно". |
| `active` | no | `true` only if there was real traffic since the last snapshot. Drives the cobalt colour and the pulse. |
| `issues` | no | Number of small errors that did not stop it. Grey count. |
| `blockedReason`, `about` | no | Plain Bulgarian, up to 400 characters. |
| `exitCode`, `nextRunAt` | no | Scripts only: exit code of the last finished run (0 to 255) and when the next one is due. `lastUsedAt` is the last start. |
| `stats` | no | Up to 12 `{label, value}` plain numbers for the detail panel. Never secrets. |
| `toolsCount`, `scope`, `lastUsedAt` | no | Shown in the details, and for MCP servers on the map. `scope`: `org`, `team`, `personal`, or your own words. |

Known system ids: `archestra` `brain` `ninerouter` `register` `corpus` `omnigraph` `baalda` `trueforge` `nod` `openmausbot`
`ops-scripts` `coolify` `proxmox` `vault`. They are always on the map, and show "Не е свързано" until first reported.
`corpus` is the factory's database and is shown as "База DuckDB / Corpus". `baalda` holds the shared notes and dashboards.

- **MCP servers** (`kind: "mcp"`, `parentId: "archestra"`) stand on the map, on a road from Archestra. Stopped ones come first.
- **New items appear by themselves.** Send them once and they are on the map. The map has 2 free places for new top-level systems. Any others are in the list, with a link under the map.
- **`generatedAt` must grow** with every snapshot. An equal or older one is ignored, and does not count as fresh data.
- **Times ahead of the server clock** by more than 2 minutes are refused: the whole document for `generatedAt`,
  one row for `observedAt`. The same goes for an `observedAt` more than 2 minutes after its own `generatedAt`. What was
  refused stays refused, however often it is sent again: send a new check with a correct time. The last good state stays
  and ages. Keep NTP running on ops-scripts.
- **Removed items** disappear after 3 newer snapshots without them.
- **One bad row** is refused, and the site says how many. The rest is used. If the row has a usable `id`, that item
  keeps its last good state and ages. A bad row never counts as a removal. Send no `null`: leave the field out.
- **Nothing readable**, or a bad envelope, keeps the previous state and shows "Данните от източника не се четат".
- **Scripts** (`kind: "script"`) are also listed in Скриптове. Exit code 10 means the script worked and found a problem:
  send `state: "ok"` with `issues: 1`. Any other failure is `blocked`. Without `lastUsedAt` a script is "Неизвестно": send it only
  after a finished run.
- **Vault:** send health only. Everything else about it, and everything under it, is dropped. This row is complete:

  ```json
  { "id": "vault", "state": "ok", "observedAt": "2026-12-25T09:59:52Z" }
  ```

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
