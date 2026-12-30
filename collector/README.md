# Live OS collector

Runs on ops-scripts. Once a minute it reads the systems and serves the documents of
[`docs/DATA-CONTRACT.md`](../docs/DATA-CONTRACT.md) behind one read-only key. It changes nothing anywhere.
Node 24 is all it needs: no packages, no build.

Deployed on ops-scripts 2026-12-25.

| Source | Reads | Key |
|---|---|---|
| Archestra | `/api/agents`, `/api/internal_mcp_catalog`, `/api/mcp_server` | Service account with `agent:read`, `mcpGateway:read`, `mcpServerInstallation:read` |
| Archestra: skills | `/api/skills` without content, `/api/agents/:id/skills` for dedicated gateways | the same account, `skill:read` |
| Archestra: who did what | `/api/mcp-tool-calls`, `/api/openappa/guardrail-events`, `/api/user/permissions`, `/api/user/permission-sources`, `/api/roles/<id>` | `log:read` + `log:admin`, `guardrailsLog:read` + `guardrailsLog:admin`, and `ac:read` for the last one |
| Archestra: limits and cost | `/api/limits`, `/api/statistics/overview`, `/api/statistics/agent-usage` | `llmLimit:read`, `usage:read`, and `member:read` for the numbers of each agent |
| 9Router | `/v1/models` | API key. 9Router has no read-only kind, so make a separate one: whoever holds it can also call models. |
| Coolify | `/api/v1/resources` | API token with `read` only |
| TrueForge | `/api/v1/agents` | None, unless login is switched on there |
| This machine | `systemctl show` for its timers | None. On with `COLLECTOR_SCRIPTS=systemd` |
| Certificates | A TLS handshake with each host in `COLLECTOR_CERT_HOSTS`, 4 times a day | None |
| Checks of this machine | `supplies.json` in `COLLECTOR_FACTS_DIR`, see [`docs/SUPPLIES.md`](../docs/SUPPLIES.md) | None. The file must be readable for this user |
| Backup machine | Proxmox `/nodes/<node>/storage/<storage>/content`, every 30 minutes, for the guests in `COLLECTOR_GUESTS` | The same token, with `Datastore.Audit` on the backup storages |
| Backup file | `backups.json` in `COLLECTOR_FACTS_DIR`, see [`docs/BACKUPS.md`](../docs/BACKUPS.md) | None |
| QM machine | `qm.json` in `COLLECTOR_FACTS_DIR`: `{version:1, rows:[<qm_observability.py document>]}` copied from the QM machine about once a minute | None. Counts only, no secrets |
| Notify | MCP tools `get_status` and `events` | Its own key, if it has one |

Except for [coding agents](#coding-agents), a new bot/client MCP gateway the collector can see stands on the map by itself, with a line to
Archestra: no manual list. A gateway in personal scope without a read grant for the collector's
account is not visible to it and cannot be invented: create new gateways with organization
read/use grants (or grant the collector account read) and they appear within a minute.

A gateway listing alone is not proof that its VM or a coding session is running.
Archestra, 9Router and TrueForge do not report whether an agent or model really answers. MCP servers and Coolify apps do carry a health state.

## Coding agents

Stage 1 is read-only: no VM script or new permission. For each coding worker use **one dedicated Archestra MCP gateway**. Set `codingAgentId` to a stable unique identifier, `codingType` to the CLI name (e.g. `Pi CLI`) and `machine` to the exact VM hostname. These are inventory labels, not proof of origin: **Непотвърден произход**. Never put secrets, paths or IP addresses in them.
`coding.mts` reads these optional fields directly, from metadata or from key/value labels:

- Set `factory` on the gateway or agent: `codeden` (also `kokimoto-SF`, `CODE-FACTORY`) or `marshal` (`Kokimoto Factory`). `codingType` is the display group, e.g. `Claude Code`. Explicit ownership beats the fallback.
- The five exact legacy aliases `sf-claude`, `sf-codex`, `sf-opencode`, `sf-cursor`, `sf-agy` belong to CodeDen. For these dedicated gateways only, absent machine labels fall back to `CODE-FACTORY` as **inventory** (`machineByFactory`), never verification of origin, power or activity. Conflicting explicit labels do not fall back. Any other `sf-` name only suggests coding. Unrecognised ownership and coding workers without a home go to **Кодери по машини**, never another building. Ordinary clients still stand on their own.
- If both records exist, use the same `codingAgentId` or an explicit `gatewayId` / `gatewaySlug` on the agent or `agentId` on the gateway. An exact shared ID or slug also works. A type alone never merges two workers. Both callers resolve to the agent in the log; only one row and the later `lastUsedAt` are shown.
- Do not set `factoryStatus`: it is not proof of machine power. Stopping an individual worker does not park the building.

### Stage 1 evidence and limits

- A real `tools/call` or a directly reported call/session timestamp within five minutes is work. Process `busy`, `running`, `tools/list`, and [`lastUsedAt`](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/types/agent.ts#L221-L227) alone are not. The existing 100-call log is a window, not every local CLI action. The latest confirmed time survives its event leaving the window. No permissions bypass: calls missing from that window are not inferred.
- Only unambiguous measurements from [agent usage](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/types/usage-statistics.ts#L311-L354) are attributed. Do not divide shared costs, join by type, treat a null agent ID as a gateway or invent zeros. `subscriptionCost` is an estimate at API prices, separate from `billedCost`. No CLI-local burn is inferred.
- The main list remains `includeTools=false`. Per minute, at most eight dedicated gateways rotate through [one ID-filtered read](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/routes/agent.ts#L233-L243) and [gateway skill assignments](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/types/agent-skill.ts#L160-L171), with a shared two-second deadline. Only counts and vetted public names are shown. Warm-up for 50 gateways: up to seven cycles for these details, not for discovery. Cache in memory only, expiring after ten minutes. Missing permissions or unsupported responses mean **Не се чете**. No tool/prompt bodies or configurations are forwarded. A parked coding VM is one garage entry; its agents are still searchable.

#### What the operator can verify on a quiet gateway

- [The agent list](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/routes/agent.ts#L302-L310) includes `toolsCount` even when tools are omitted. Keep the gateway's count and the separate profile count through a join. The detailed read excludes subagent delegations. A missing MCP catalogue can prevent name resolution but cannot erase a measured tool count.
- [Gateway assignments](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/services/agent-skill-assignment.ts#L139-L155) are read independently of the global skill catalogue with the same read-only account. Explicit assignments are counted separately from Auto mode; a response without `mcpSkills` can still carry assigned skills. A refusal returns a gap, never an inferred zero.
- [The call journal](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/routes/mcp-tool-call.ts#L19-L38) can include fewer than all users' records. Count distinct visible calls, confirmed failures and unknown outcomes for the worker. These are not a full day of traffic. [Client usage groups](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/models/agent-usage-statistics.ts#L90-L115) have a null `agentId`; do not attribute them by client name or ID. Missing cost and unavailable local CLI settings are explained in the panel.
- `tests/e2e/sf-source.ts` supplies local HTTP responses to the real collector. It checks the site with and without a matching usage row. Actual counts, permissions and the installed collector revision still require a separate check on the running system. No scope changes or per-VM installation are required by this code.

## 2D garage

- On each minute's existing Proxmox cluster read, use only non-template VM/LXC guests on an online host. Match the exact name (case-insensitive). The known factory names include `CODE-FACTORY` and `marshal`. Ambiguity is unknown, not a first match. For exceptions use `COLLECTOR_GUESTS` with the stable system ID (examples: `161=client/qm,162=factory/marshal`). Verify the real IDs separately before rollout; these are fictitious. This setting also controls backup attribution.
- Only linked Archestra clients, factories and installed MCP units can park. A companion MCP, child app or worker is not a second entry. The first stop is provisional; two consecutive readings for the same VM confirm arrival. Two running readings bring it back. Missing, refused, offline-host or stale measurements break a pair but preserve the last location as **Неизвестно**. There is one **Аларми** event per arrival. The normal state file keeps locations, readings and the bounded event history over a restart.
- Operational CORE is fixed by `CORE_IDS`. A fault, explicit removal or stop remains red when visible and is never parked, even with `COLLECTOR_QUIET`. Exception: **Nod** and **OpenMausBot** stay grey and inactive when powered off, red on failure, never in the garage. No separate reserve mode. Personal [map visibility](../docs/DATA-CONTRACT.md) can hide these two, Baalda, 9Router and ops-scripts without changing their alarm or power policy.

## Archestra: reads and coverage

A 401/403 on a data endpoint stays `denied` for that source. Old rows keep their old `readAt`. This is neither a system outage nor a
reason to change credentials. After a successful log read, the collector checks user permissions once per cycle for both logs:

| Evidence for this resource | `state` | `scope` |
|---|---|---|
| `read` and `admin` | `ok` | `admin` (organization) |
| `read` without `admin` | `own` | `own` (only this account) |
| No lookup below gives a grant we can read | `ok` | `unknown` |

The grants come from `/api/user/permissions`. When that answers 404, as for a service account, from `/api/user/permission-sources`. What these two say
about our key always wins. Only when they say nothing and `ARCHESTRA_COLLECTOR_ROLE` is set, they come from `GET /api/roles/<id>`, field `permission`.

- `ARCHESTRA_COLLECTOR_ROLE` is the **id** of the role. Archestra looks custom roles up by id only: a name gives 404, so the scope stays `unknown`.
  Find it with `GET /api/roles?kind=custom&limit=100`: the `id` of the row whose `name` is `live-os-collector`.
- The fixed name of the role must match too: `ARCHESTRA_COLLECTOR_ROLE_NAME`, `live-os-collector` when empty. Archestra stores it in the field `role`
  as `live_os_collector`; both spellings are accepted. Give the name the role was **created** with: a later rename does not change that field.
- `ac:read` lets the key read roles and what they allow. It cannot change a role or give one, and it opens no log. It is needed
  because Archestra refuses `/api/roles` without it. A role without `ac:read` cannot be the role that has just read it, and is ignored.
- **Without `ARCHESTRA_COLLECTOR_ACCOUNT` the tie between the key and the role is a declaration of the operator, not a proof.** The id, the name and
  `ac:read` catch a wrong copy. They cannot show that this key has this role. Change the settings when the key gets another role.
- **With it the key identifies itself.** Set the id of its service account and give that account `read` on itself. `GET /api/service-accounts/<id>`
  then shows the role of the account and the first 16 characters of its keys. They must match ours and the role above. If they do not, or the answer is
  refused, the scope is `unknown`: it does not fall back to the declaration. A list of API keys (`/api/api-keys`) has no role in it, so it does not help.
- A 403, a 404 or another shape is `unknown`. Shape taken from upstream
  [route](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/routes/organization-role.ts),
  [type](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/types/role.ts) and
  [lookup](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/models/organization-role.ts).

A successful read is not proof of coverage. The site shows the events even with unknown scope and does not declare the log clear.
`log:admin` and `guardrailsLog:admin` allow broader access to log content. Do not add them just to remove a warning.
The discovery list requests `includeTools=false`. See the bounded, coding-only projection above. Tool names are not part of profiles or cached rows.
See upstream [agents](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/routes/agent.ts#L302-L310),
[tool calls](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/routes/mcp-tool-call.ts)
and [Guardrails](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/routes/openappa-external-consults/openappa-external-consults.routes.ts#L138).

### Verify an upgrade

1. Deploy the site first: an old UI cannot distinguish unknown coverage from full coverage. Update the collector to the same reviewed revision.
2. On the collector host, restart only `live-os-collector` and confirm the service is active. Keep its state and its own identity.
3. After the operator changes the role, allow one fresh poll. Signed in, check `/api/activity`: `mode=live`, `source.state=ok`,
   and `readAt` after both the restart and the grant for `actions`, `guardrails`, `limits` and `usage`. Inspect the log scopes separately.
   `--once` with the existing settings prints the same sight fields for a new, independent read. Its exit status and `/health` alone do not prove access.
4. Check `/api/status` and one agent panel: only the count is present. No need to export payloads, account data or event text.

Checks whose answer is in words we do not know are `unclear`, never "allowed". The words were taken from the public source of Archestra
(25.12.2026) and still have to be compared with real rows once the rights are there.

## Baalda · folder counts only

On the **active collector gateway** (check `ARCHESTRA_GATEWAY_SLUG`, not just the display name), the operator must allow
`baalda__list_folders` alongside `baalda__list_vaults` and `baalda__list_notes` and confirm a read in the collector's own scope.
No `read_note`, search, write, new credential or change to other agents is needed. The collector cannot grant itself access.

After updating the collector, verify a fresh private `/status` by following `parentId` from `baalda` through the vault and its folders.
Each `Бележки` is a **direct** count. `В корена` is not a folder. `Personal` is one count with no descendants. Only aggregate
file types are reported. `Табла` counts HTML files, not attachments. An incomplete read is `Не се чете`, not zero.
Do not export the upstream responses, note titles, filenames, IDs or cursors. See [Baalda's read contract](https://github.com/naveedharri/baalda/blob/d6e3c4ab750d0cebf442bddc24637ce51602224e/app/apps/server/src/mcp/tools.ts#L414-L459).

## Notify

Real shape, seen live 2026-12-25 with `--probe`: events are `{id, ts, type, source, title, body}`.
The type decides the channel: `info` and decisions go to Доклади, `learning` goes to Учене, `alarm`, `bot_stuck` and
`approval_request` go to Аларми. An unknown type is an error, never dropped in silence.
To see the field names again, without any values: `node collector/main.mts --probe`.

Test messages are left out: a title that begins with `TEST` or `ТЕСТ` in capitals, and an `info` event whose text begins so. Notify has no tool to
delete an event, so any other one is named by its id in `NOTIFY_IGNORE_EVENTS`. That never touches an approval request, which is read on its own.
Учене stays empty until somebody publishes an event with type `learning`. No `channel` field is needed.
A report (`info`) or lesson (`learning`) that the same sender publishes again with the same `ref_id` is shown once, the newest. Alarms, requests,
decisions and task updates are never merged. This needs the events tool to return `ref_id`.

An `approval_request` can also carry the details for the approval card, see [`docs/APPROVALS.md`](../docs/APPROVALS.md).
They are served at `/approvals`. One without details stays a plain message, and Live OS says that it cannot read it.

## What moves a line

A line is active for one snapshot, about a minute. Dots move for that entire time; the 3.2-second arrival pulse plays only once. It is active when, since the look before:

| Signal | Line | Right |
|---|---|---|
| `lastUsedAt` of an MCP server grew | to that server, and to the system it leads to | none more |
| `lastUsedAt` of a client's gateway grew | to that client | none more |
| A new `tools/call` in the log of Archestra | the same as above, exact | `log:read` + `log:admin` |
| Such a call ended in an error | the same, in red | the same |

- **Our own reading is not traffic.** This program calls Hindsight, NocoDB, DuckDB, OmniGraph, Baalda and Nod through Archestra every minute, and that
  too moves their `lastUsedAt`. A use of these servers within 10 seconds of our calls is left out, and so are the gateway of this program and
  its calls in the log. A real use at that very moment is missed until the log can be read. Missed, never invented.
- Archestra writes `lastUsedAt` at most every 30 seconds, so several calls are one stream.
- An approval has no signal of its own: a request that only waits moves no data. The call to Notify that carries it counts if it goes through Archestra.
- 9Router has no line: Archestra does not reach it through MCP.
- Internal agents have no line. Coding agents share their factory's single line to Archestra.

## Scripts

`timers.mts` lists the timers in `/etc/systemd/system`, so a new one appears by itself. Timers of the Linux packages are left out.
It reads the exit code, the last start, the next start and the description. Never the command line, environment or log.

| Last run | On the site |
|---|---|
| 0 | "Мина успешно" |
| 10 | "Откри проблем", grey. The alarm itself comes through Notify. |
| None finished yet | "Неизвестно" |
| 1 | Red: the check could not see |
| Any other code, a timeout, a crash, or a stopped timer | Red, with the reason |

- A timer that is switched off (`disabled`) is left out. One stopped on purpose for a while: add its id to `COLLECTOR_QUIET`.
- "Next start" is known only for timers with `OnCalendar`.
- Scripts started by cron, by hand, in Muse or on another machine are not seen.

## What changed

`changes.mts` compares each look with the one before and sends a message when a part breaks or works again: scripts to
Скриптове, the rest to Диагностика. The latest 100 of each are kept over a restart. The first look makes no messages.

**Update the site before the collector.** An older site does not know these two channels and counts their messages as unreadable.

## What changed before a problem (board #200)

`history.mts` compares marks between two looks and keeps what changed for 7 days, over a restart too. A change lies between the look before and the look
that saw it, unless the system gives the exact time. It never says that a change caused anything.

| Part | New version | Restart | Settings |
|---|---|---|---|
| Coolify apps | last finished deploy, asked every 5 minutes, or another commit | `last_restart_at` | `config_hash` |
| Archestra agents | – | – | their version number |
| MCP servers | – | – | the catalog entry was edited |
| Physical machines | – | `uptime` from Proxmox | – |

Everything else has no marks, and the panel says so. The time of a deploy comes from the clock of Coolify.

## When something fails

- Old rows stay with their old time, so the map shows their real age. This holds over a restart too.
- A system has "Има проблем" for silence only after 3 misses in a row **and** while another system answers. If none answers, the collector is
  blind and says nothing is stopped.
- A refused key or a strange answer never means "stopped". After 3 misses it becomes a message in Аларми.

## Install, after review

1. Node 24 on ops-scripts, and this repository in `/opt/live-os`.
2. `/etc/live-os-collector/`, owned by root, mode 700: `settings.env` from `settings.example.env`, and one file per key:
   `read-key` (`openssl rand -hex 32`), `archestra-key`, `ninerouter-key`, `coolify-key`, `notify-key` (empty if none).
3. Try it once. It prints counts, no names. Exit 0: all read. Exit 1: something is not visible.
   ```sh
   cd /etc/live-os-collector && set -a && . ./settings.env && set +a
   for k in read archestra ninerouter coolify notify; do export "$([ $k = read ] && echo COLLECTOR_READ || echo ${k^^})_KEY_FILE=$PWD/$k-key"; done
   node /opt/live-os/collector/main.mts --once
   ```
4. Make the user, then install the service:
   ```sh
   install -m 644 /opt/live-os/collector/live-os-collector.sysusers.conf /etc/sysusers.d/live-os-collector.conf
   systemd-sysusers live-os-collector.conf && id live-os-collector   # uid 63192
   install -m 644 /opt/live-os/collector/live-os-collector.service /etc/systemd/system/
   systemctl daemon-reload && systemctl enable --now live-os-collector
   ```
   A drop-in that already sets this user can be removed after that (`systemctl revert` would also remove the unit file, so
   delete the drop-in by hand). Do not go back to `DynamicUser=yes`: in an LXC container the scripts are then not read.
5. In Coolify, for Live OS. Its container must reach this address:
   `ARCHESTRA_STATUS_URL=http://<address>:8787/status`, `NOTIFY_FEED_URL=http://<address>:8787/feed`,
   and the content of `read-key` in both `ARCHESTRA_READ_KEY` and `NOTIFY_READ_KEY`.

`GET /health` needs no key. It answers 503 when the loop has not finished for 3 minutes.

Answer checks (board #199) are off until the probe proxy is installed: [`docs/RESPONSE-CHECK.md`](../docs/RESPONSE-CHECK.md).

Undo: empty the two addresses in Coolify, then `systemctl disable --now live-os-collector`.
