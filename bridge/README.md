# Live OS approvals bridge

The program that gives a tool after Kostadin's signed "yes". Live OS only signs;
see [`docs/APPROVALS.md`](../docs/APPROVALS.md) for the whole contract.
Runs on ops-scripts from a systemd timer, once a minute. Node 24, no packages.
**New grants off by default**: it gives nothing unless `BRIDGE_ENABLED=1`. Take-aways always run.

Each run, in this order:

1. Takes away every grant whose hard end has passed (`BRIDGE_GRANT_HOURS`, default 1,
   never past the signed expiry). A failed take-away is retried next run.
2. Reads the requests from the collector `/approvals` and asks Live OS
   `GET /api/decisions/<id>` for each one it has never claimed or refused for good.
3. Verifies the EdDSA signature with its own copy of the public key, the issuer,
   the expiry, and that agent/tool/access/task are exactly the request it holds.
   The `tool=access` pair must be on the bridge's own allowlist
   (`BRIDGE_ALLOWLIST`, separate from `LIVEOS_APPROVABLE_TOOLS`), and the
   forbidden-words lock (admin, secrets, money, deletion, English and Bulgarian)
   must pass. The signed digest is recomputed from the held request, the task
   must be a board task number, and a yes older than 5 minutes is never carried
   out. Any doubt: nothing is given.
4. Claims the request id in sqlite (`bridge.db` in the state directory).
   The primary key decides: a second run, parallel or later, gives nothing.
5. Gives the tool through Archestra `bulk-assign` with dynamic credential
   resolution, then reads the agent's tools back to confirm. Agent and tool are
   resolved by exact name; zero or several matches refuse. If the agent already
   had the tool, nothing is given and nothing is later taken away. If the give
   fails or cannot be confirmed after the claim, the bridge tries to take it
   back at once and burns the yes either way: Kostadin approves a new request
   instead. A crash between claim and confirmation is reconciled next run from
   Archestra's own list, never by giving again. A take-away that cannot be
   confirmed retries every minute and exits 10, so it alarms instead of hiding.

**Final refusals** go in `bridge_refusals` in the same `bridge.db`: counted and
logged once (the line ends in `, final`), then skipped in silence. A refused id can
never be claimed. Final are: denied, expired, stale, any field, action or digest
mismatch, two versions of one id, a task that is not a board task, forbidden words.
**Not final**, tried again each run: Live OS or Archestra not answering, agent or
tool not found, a pair not on the allowlist (its yes goes stale in 5 minutes and
is then final), and an answer that cannot be authenticated (signature, key id,
header, issuer, issued in the future). The last group stays loud on purpose: it
means a wrong key, a wrong clock or a forgery, not an answer from Kostadin.

Known limits, honestly:

- A tool that has never been assigned to anyone is not found by name and is refused.
- The take-away is by hard time end, not by task end: there is no reliable
  "task finished" signal yet.
- The Archestra key needs agent read + tool assign/remove. A dedicated minimal
  service account is the right key; creating one needs `serviceAccount:create`
  and `ac:create`, which the collector key does not have.

## Install, after review

1. This repository in `/opt/live-os` on ops-scripts (same checkout as the collector).
2. `/etc/live-os-bridge/`, owned by root, mode 700: `settings.env` from
   `settings.example.env`, and one file per key, mode 600: `collector-read-key`
   (the collector's read key), `decisions-key` (the same value as Coolify
   `LIVEOS_DECISIONS_KEY`), `archestra-key`, `public-key.txt` (one line, base64
   SPKI). Keys move system-to-system, never through chat.
3. Make the user, then install the units:

   ```sh
   install -m 644 /opt/live-os/bridge/live-os-bridge.sysusers.conf /etc/sysusers.d/live-os-bridge.conf
   systemd-sysusers live-os-bridge.conf && id live-os-bridge   # uid 63193
   install -m 644 /opt/live-os/bridge/live-os-bridge.service /etc/systemd/system/
   install -m 644 /opt/live-os/bridge/live-os-bridge.timer /etc/systemd/system/
   systemctl daemon-reload && systemctl enable --now live-os-bridge.timer
   ```

4. Try it off first: `systemctl start live-os-bridge` prints that new grants are off.
   Then set `BRIDGE_ENABLED=1` and watch `journalctl -u live-os-bridge`.

**Off:** `BRIDGE_ENABLED=0`, or `systemctl disable --now live-os-bridge.timer`.
Grants already given are then taken away by hand in Archestra, or by one last
run with the bridge on after their hard end.
