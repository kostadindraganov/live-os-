# Approvals

An agent lacks a tool. **Notify** tells Kostadin. **Live OS** shows the request, takes his answer and signs it. **Whoever gives
the tool** (the bridge in [`bridge/`](../bridge/README.md), on ops-scripts) reads the signed answer and checks it. Live OS itself
gives nothing and calls nobody.

```
agent -> Notify -> collector /approvals -> Live OS -> his answer, signed -> GET /api/decisions/<id> -> bridge
```

## Rules

- One answer to one request, for one task. There is no "approve all" and no permission that outlives the task.
- A request lives 24 hours from the time Notify gave the event. The sender can shorten this, never extend it. An event
  without a time from Notify counts as unreadable. No answer is a refusal.
- The first version of a request is kept. If one id comes with different content, in one document or in several, it can only be
  refused, and that is remembered. A version that cannot be read counts as different, also when it
  came first: its id is remembered for 30 days after it was last seen, without its content. Exact copies are one request.
- Before writing an answer Live OS reads the source again. If it is silent, unreadable or older than 3 minutes, nothing is
  written, neither a "yes" nor a refusal.
- An answer is written once. The database refuses to change or delete it.
- **Only what is on the list can be allowed.** `LIVEOS_APPROVABLE_TOOLS` names each tool with its access, exactly and without
  wildcards. Any other request is shown and can only be refused. The list is empty until someone fills it. Before adding a tool,
  check what it really does: one that can run any command or query does not belong there.
- **Never from here:** admin rights, passwords and keys, money, deletion. The site does not start with a tool on the list that is named
  like that, and a request whose tool, reason or task mentions them can only be refused, in English and Bulgarian. This second check
  reads words, so it also stops some harmless requests.
- **The bridge must keep its own list too.** It is the last gate.

## Request

Notify event `{id, ts, type: "approval_request", source, title, body}` with an `approval` object. If Notify cannot carry
an extra field, put it as the last line of `body`: `approval: {…}` on one line. That line is not shown to him.

```json
{ "agent": "Researcher", "tool": "exa__search", "access": "read", "reason": "Трябва да провери новите версии.",
  "task": { "id": "FT-412", "title": "Преглед на версиите" } }
```

| Field | Needed | Meaning |
|---|---|---|
| `agent` | yes | Up to 60 characters |
| `tool` | yes | Exact name. Latin letters, digits and `. _ : / -` |
| `access` | yes | `read` or `write`. Anything else can only be refused |
| `reason` | yes | Plain text for him, up to 600 characters. No hidden characters |
| `task` | yes | `id` and `title` of the task that is running now |
| `expiresAt` | no | Earlier than 24 hours |
| `actionHash` | no | SHA-256 of the exact call, 64 hex characters. It is signed too |

The request id becomes `notify-<event id>`. Never use an event id twice.

## Decision

`GET /api/decisions/notify-<event id>` with `Authorization: Bearer <LIVEOS_DECISIONS_KEY>` answers
`{"status": "pending" | "approved" | "denied" | "expired", "token": "…" | null}`. 401: wrong key or not set up. 404: not known (yet).

`token` is a compact JWS (`EdDSA`, `typ: liveos-decision+jwt`) with `iss`, `jti` (request id), `decision` (`approve` or `deny`), `agent`, `tool`,
`access`, `task`, `actionHash` if given, `digest`, `iat`, `exp`.

**The bridge must**, before it gives anything:

1. Verify the signature with its own copy of the public key. Ignore `status`, trust only the token.
2. Check `iss`, `decision == "approve"`, `exp`, and that `jti`, `agent`, `tool`, `access` and `task` are those of the request it holds.
3. Record `jti` as used in the same step that gives the tool, and refuse it the second time. Live OS cannot do this part.
4. Take the tool away when the task ends, or at a hard time end. The bridge uses a hard end (default 4 hours).

```js
import { createPublicKey, verify } from "node:crypto";
const key = createPublicKey({ key: Buffer.from(PUBLIC_KEY, "base64"), format: "der", type: "spki" });
const [head, body, signature] = token.split(".");
if (!verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))) throw new Error("not signed by Live OS");
const decision = JSON.parse(Buffer.from(body, "base64url"));
```

## Answers of `POST /api/approvals/<id>`

Body: `{"decision": "approve" | "deny", "digest": "<fingerprint from the screen>"}`, with his session and the CSRF header.

| Code | Meaning |
|---|---|
| 200 | Written |
| 400, 413 | Not a valid body, or too large |
| 401 | No session |
| 403 | No CSRF token, or another site |
| 404 | No such request |
| 409 | Already answered, or not the content he saw |
| 410 | Over |
| 422 | Can only be refused |
| 503 with `source_unavailable` | The source of the requests is not there or not fresh. Nothing is written |

Any other failure, also a 5xx from a proxy, does not say whether the answer was written. The site then says that it does not know,
and reads `GET /api/approvals` to see.

## Switch it on

1. `node scripts/signing-key.mjs` on a private machine. The `LIVEOS_SIGNING_KEY` line goes into Coolify and nowhere else.
   The public key goes to the bridge.
2. In Coolify also: `LIVEOS_DECISIONS_KEY` (`openssl rand -hex 32`), `APPROVALS_URL=http://<collector>:8787/approvals`, and
   `APPROVALS_READ_KEY` with the collector's `read-key`. With only some of the four the site does not start.
3. `LIVEOS_APPROVABLE_TOOLS`, for example `exa__search=read`. Without it nothing can be allowed.
4. Send one test request, answer it, and verify the token on the bridge.

**Off:** empty all four and redeploy. **New key:** run the script again and replace both halves together. Old answers then no longer verify.
