#!/usr/bin/env python3
"""System + agent score ceilings — deterministic, 0 LLM tokens.

Same model as jarvis-score-breakdown.py / brain-score-breakdown.py: runs on
ops-scripts inside the existing 3-day Audit Agent cycle (the agent execs it,
reads the JSON and records it; never a manual chat helper). The script gives
scriptScore/ceiling; the auditor may only lower a final score, with a reason
in evidence/note, never raise it above the ceiling. A factor with no fresh
measurable source is UNKNOWN and capped at 5 — never invented. Scale 0-10.

System weights (100): agent report success 25 (the work itself), collector
sources working 20 (15 sources; if data cannot be read nothing else is
trustworthy), watchdog alerts 15 (runaway/burn risk), board state 15
(In Progress over the WIP limit 15 + blocked tasks = overload), fresh
observability problems 24h 15 (unresolved breakage), data freshness 10
(daily briefs). Sources are all existing: Register agent_reports /
agent_daily_briefs, Kaneo Factory Ops board, collector state.json,
watchdog-events.jsonl — read via the ops MCP client or local files.

Agent ceiling (per agent, last 3 days of agent_reports, the audit window):
ceiling = floor0.1(min(cap_by_report_count, 10*done/(done+failed)));
cap 1-2 reports=6, 3-5=7, 6-9=8, 10-14=8.5, 15-29=9, 30+=9.5.
10 never from reports alone. Below the ceiling only with a recorded reason;
without a reason the score IS the ceiling (apply_reason enforces this).
Archived / no-evidence agents get no row (honest "no score").
Output: one JSON object. --self-test uses planted data.
"""
import argparse, json, math, re, subprocess, sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE = "prkteyt5h6vgs7w"
TABLES = {"agent_reports": "msqw28dyvq3fyha", "agent_daily_briefs": "mm4rkx81e9f0if8"}
CLIENT = Path("/opt/ops-scripts/bin/mcp_client.py")
BOARD_PROJECT = "l03oktdmv53u9lywcy685oq3"  # Kaneo Factory Ops
WIP_LIMIT = 15
EXPECTED_SOURCES = 15
WEIGHTS = [("reports", "Успех на агентските доклади", 25),
           ("sources", "Работещи източници на колектора", 20),
           ("watchdog", "Watchdog алерти", 15),
           ("board", "Състояние на борда", 15),
           ("observability", "Свежи проблеми (24ч)", 15),
           ("freshness", "Свежест на данните", 10)]
UNKNOWN_CAP = 5.0
AUTOMATION = {"tokens-sync", "omnigraph-event", "corpus-enrich"}


def parse_ts(v):
    if not v:
        return None
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def clamp(x):
    return round(max(0.0, min(10.0, x)), 2)


def read_jsonl(path):
    try:
        return [json.loads(l) for l in Path(path).read_text().splitlines() if l.strip()]
    except (OSError, ValueError):
        return []


def mcp(tool, args):
    p = subprocess.run([sys.executable, str(CLIENT), "call-tool", "--name",
                        "archestra__run_tool", "--arguments-stdin"],
                       input=json.dumps({"tool_name": tool, "tool_args": args}),
                       capture_output=True, text=True, timeout=180)
    if p.returncode != 0:
        raise RuntimeError(f"mcp client rc={p.returncode}")
    d = json.loads(p.stdout)
    if d.get("isError"):
        raise RuntimeError(f"mcp tool error: {tool}")
    if d.get("structuredContent") is not None:
        return d["structuredContent"]
    return json.loads(d["content"][0]["text"])


def register_rows():
    out = {}
    for name, table in TABLES.items():
        rows, page = [], 1
        while page <= 15:
            d = mcp("nocodb__queryrecords",
                    {"baseId": BASE, "tableId": table, "page": page, "pageSize": 100})
            rec = d.get("records", [])
            rows += [r.get("fields", {}) for r in rec]
            if len(rec) < 100:
                break
            page += 1
        out[name] = rows
    return out


def board_counts():
    """Kaneo Factory Ops: counts by status + blocked label. Pure-ish read."""
    by_status, blocked, seen, page = Counter(), 0, set(), 1
    while page <= 50:
        d = mcp("kaneo_archestra_oauth__list_tasks",
                {"projectId": BOARD_PROJECT, "limit": 100, "page": page})
        data = d.get("data", d)
        tasks = []
        for col in data.get("columns", []) or []:
            tasks += col.get("tasks", []) or []
        tasks += data.get("tasks", []) or []
        for t in tasks:
            if not isinstance(t, dict) or t.get("id") in seen:
                continue
            seen.add(t.get("id"))
            by_status[t.get("status") or "unknown"] += 1
            if any((l.get("name") == "blocked") for l in t.get("labels") or []
                   if isinstance(l, dict)):
                blocked += 1
        if page >= (d.get("pagination") or {}).get("totalPages", 1):
            break
        page += 1
    return {"by_status": dict(by_status), "blocked": blocked}


def local_data(root):
    state = None
    for candidate in (Path("/var/lib/live-os-collector/state.json"),
                      Path(root) / "live-os-state.json"):
        try:
            state = json.loads(candidate.read_text())
            break
        except (OSError, ValueError):
            continue
    return {"collector_state": state,
            "watchdog": read_jsonl(Path(root) / "watchdog-events.jsonl")}


def cap_by_count(n):
    for limit, cap in ((2, 6.0), (5, 7.0), (9, 8.0), (14, 8.5), (29, 9.0)):
        if n <= limit:
            return cap
    return 9.5


def agent_ceiling(done, failed):
    total = done + failed
    if total <= 0:
        return None
    return math.floor(min(cap_by_count(total), 10 * done / total) * 10) / 10


def apply_reason(ceiling, proposed, reason):
    """Final score: never above ceiling; below only with a recorded reason."""
    if proposed is None:
        return ceiling
    if proposed >= ceiling:
        return ceiling
    return round(proposed, 1) if reason and str(reason).strip() else ceiling


def agent_scores(reports, now):
    """Per-agent ceilings from the last 3 days (the audit window)."""
    since = now - timedelta(days=3)
    agg = defaultdict(lambda: {"done": 0, "failed": 0})
    for r in reports or []:
        # Merge display name and slug forms of the same agent
        # ("Brain Miner" / "brain-miner") before counting evidence.
        agent = re.sub(r"[^a-z0-9]+", "-", str(r.get("agent") or "").lower()).strip("-")
        if not agent or agent in AUTOMATION or agent.startswith(("archived-", "archived")):
            continue
        ts = parse_ts(r.get("finished_at") or r.get("started_at"))
        if ts is None or ts < since or r.get("status") not in ("done", "failed"):
            continue
        agg[agent][r["status"]] += 1
    out = []
    for agent in sorted(agg):
        done, failed = agg[agent]["done"], agg[agent]["failed"]
        out.append({"agent": agent, "done": done, "failed": failed,
                    "reports": done + failed, "ceiling": agent_ceiling(done, failed)})
    return out


def compute(reg, board, local, now):
    """Plain data in, breakdown dict out. Pure."""
    dims = {}
    reports = [r for r in reg.get("agent_reports") or []
               if str(r.get("agent", "")) not in AUTOMATION
               and (parse_ts(r.get("finished_at") or r.get("started_at")) or now)
               >= now - timedelta(days=7)]
    done = sum(1 for r in reports if r.get("status") == "done")
    failed = sum(1 for r in reports if r.get("status") == "failed")
    if done + failed >= 20:
        dims["reports"] = (clamp(10 * done / (done + failed)),
                           f"{done} успешни / {failed} провалени доклада за 7 дни")
    else:
        dims["reports"] = (None, "няма достатъчно доклади (UNKNOWN)")

    state = local.get("collector_state") or {}
    memory = state.get("memory") or []
    if memory:
        ok = sum(1 for _name, m in memory
                 if not m.get("trouble")
                 and (parse_ts(m.get("readAt")) or now - timedelta(days=1))
                 >= now - timedelta(minutes=10))
        dims["sources"] = (clamp(10 * ok / EXPECTED_SOURCES),
                           f"{ok}/{EXPECTED_SOURCES} източника работят и са свежи")
        fresh, seen = 0, set()
        for _name, m in memory:
            for r in m.get("rows") or []:
                since = parse_ts(r.get("problemSince"))
                if (r.get("state") == "blocked" or (r.get("issues") or 0) > 0) \
                        and since and since >= now - timedelta(hours=24) \
                        and r.get("id") not in seen:
                    seen.add(r.get("id"))
                    fresh += 1
        dims["observability"] = (clamp(10 - 1.5 * fresh),
                                 f"{fresh} свежи неразрешени проблема за 24ч")
    else:
        dims["sources"] = (None, "състоянието на колектора не се чете (UNKNOWN)")
        dims["observability"] = (None, "observability не се чете (UNKNOWN)")

    watchdog = [e for e in local.get("watchdog") or []
                if (parse_ts(e.get("at")) or now) >= now - timedelta(days=7)]
    if watchdog:
        alerts = sum(1 for e in watchdog
                     if e.get("kind") in ("would_kill", "global_burn_alert"))
        dims["watchdog"] = (clamp(10 - 0.5 * alerts),
                            f"{alerts} watchdog алерта за 7 дни")
    else:
        dims["watchdog"] = (None, "няма watchdog записи (UNKNOWN)")

    if board and board.get("by_status") is not None:
        ip = int(board["by_status"].get("in-progress", 0))
        blocked = int(board.get("blocked", 0))
        over = max(0, ip - WIP_LIMIT)
        dims["board"] = (clamp(10 - 0.3 * over - 0.5 * blocked),
                         f"In Progress {ip} (лимит {WIP_LIMIT}, над с {over}), "
                         f"блокирани {blocked}")
    else:
        dims["board"] = (None, "бордът не се чете (UNKNOWN)")

    briefs = [r for r in reg.get("agent_daily_briefs") or []
              if (parse_ts(r.get("brief_date")) or now - timedelta(days=99))
              >= now - timedelta(days=3)]
    if briefs:
        agents = {str(r.get("agent")) for r in briefs if r.get("agent")}
        newest = max(parse_ts(r.get("brief_date")) for r in briefs)
        age_days = (now - newest).total_seconds() / 86400
        dims["freshness"] = (clamp(10 - 2 * max(0.0, age_days - 1)),
                             f"последен дневен доклад преди {age_days:.1f} дни, "
                             f"{len(agents)} агента за 3 дни")
    else:
        dims["freshness"] = (None, "няма свежи дневни доклади (UNKNOWN)")

    factors, unknown, weighted = [], [], 0.0
    for key, label, weight in WEIGHTS:
        score, evidence = dims[key]
        if score is None:
            unknown.append(key)
            score = UNKNOWN_CAP
            label = f"{label} (UNKNOWN)"
        weighted += score * weight / 100
        factors.append({"label": label[:60], "score": score,
                        "weight": weight, "evidence": evidence})
    ceiling = clamp(weighted)
    basis = (f"Скрипт от измерими данни; UNKNOWN = {len(unknown)} "
             f"({', '.join(unknown) if unknown else 'няма'}), таван {ceiling}.")[:240]
    agents = agent_scores(reg.get("agent_reports"), now)
    avg = round(sum(a["ceiling"] for a in agents) / len(agents), 1) if agents else None
    return {"v": 1, "scriptScore": ceiling, "ceiling": ceiling, "basis": basis,
            "factors": [{"label": f["label"], "score": f["score"]} for f in factors],
            "detail": factors, "unknown": unknown, "agents": agents,
            "agentsAvgCeiling": avg, "computedAt": now.isoformat()}


def self_test():
    now = datetime(2026, 12, 26, tzinfo=timezone.utc)
    reg = {"agent_reports":
           [{"agent": "template-agent", "status": "done",
             "finished_at": "2026-12-25T00:00:00Z"}] * 6
           + [{"agent": "youtube-researcher", "status": "done",
               "finished_at": "2026-12-25T00:00:00Z"}] * 6
           + [{"agent": "opportunities-scout", "status": "done",
               "finished_at": "2026-12-25T00:00:00Z"}] * 6
           + [{"agent": "opportunities-scout", "status": "failed",
               "finished_at": "2026-12-25T00:00:00Z"}]
           + [{"agent": "research-worker", "status": "done",
               "finished_at": "2026-12-25T00:00:00Z"}] * 5
           + [{"agent": "research-worker", "status": "failed",
               "finished_at": "2026-12-25T00:00:00Z"}] * 3
           + [{"agent": f"a{i % 10}", "status": "done" if i < 73 else "failed",
               "finished_at": "2026-12-25T00:00:00Z"} for i in range(73)],
           "agent_daily_briefs": [{"agent": f"a{i}", "brief_date": "2026-12-25"}
                                  for i in range(20)]}
    # reports 7d: done 6+6+6+5+73=96, failed 1+3=4 -> 9.6
    board = {"by_status": {"in-progress": 23, "backlog": 13}, "blocked": 3}
    state = {"memory": [[f"s{i}", {"readAt": "2026-12-26T00:00:00Z", "trouble": None,
                                   "rows": []}] for i in range(15)]}
    state["memory"][0][1]["rows"] = [
        {"id": "x", "state": "blocked", "problemSince": "2026-12-25T12:00:00Z"},
        {"id": "y", "state": "ok", "issues": 2, "problemSince": "2026-12-25T13:00:00Z"},
        {"id": "old", "state": "blocked", "problemSince": "2026-12-20T00:00:00Z"}]
    local = {"collector_state": state,
             "watchdog": [{"at": "2026-12-25T00:00:00Z", "kind": "would_kill"}] * 6
             + [{"at": "2026-12-25T00:00:00Z", "kind": "heartbeat"}]}
    r = compute(reg, board, local, now)
    by = {f["label"]: f["score"] for f in r["detail"]}
    assert r["unknown"] == [], r
    assert by["Успех на агентските доклади"] == 9.6, by
    assert by["Работещи източници на колектора"] == 10.0, by
    assert by["Watchdog алерти"] == 7.0, by           # 10 - 0.5*6
    assert by["Състояние на борда"] == 6.1, by         # 10 - 0.3*8 - 0.5*3
    assert by["Свежи проблеми (24ч)"] == 7.0, by       # 10 - 1.5*2, old excluded
    assert by["Свежест на данните"] == 10.0, by
    # 9.6*.25 + 10*.2 + 7*.15 + 6.1*.15 + 7*.15 + 10*.1 = 8.415
    assert abs(r["ceiling"] - 8.41) < 0.011, r["ceiling"]
    agents = {a["agent"]: a["ceiling"] for a in r["agents"]}
    assert agents["template-agent"] == 8.0, agents     # 6 clean, cap 8
    assert agents["youtube-researcher"] == 8.0, agents
    assert agents["opportunities-scout"] == 8.0, agents  # 6/1: min(8, 8.57)
    assert agents["research-worker"] == 6.2, agents    # 5/3: min(8, 6.25)->6.2
    assert agent_ceiling(1, 0) == 6.0 and agent_ceiling(30, 0) == 9.5
    assert agent_ceiling(0, 0) is None
    # reason rule: below ceiling without reason -> ceiling; with reason -> kept;
    # above ceiling -> ceiling.
    assert apply_reason(8.0, 6.0, None) == 8.0
    assert apply_reason(8.0, 6.0, "") == 8.0
    assert apply_reason(8.0, 6.0, "1 failed blocked missing tools") == 6.0
    assert apply_reason(8.0, 9.0, "great") == 8.0
    assert apply_reason(8.0, None, None) == 8.0
    empty = compute({}, None, {}, now)
    assert len(empty["unknown"]) == 6 and empty["ceiling"] == 5.0, empty
    assert empty["agents"] == [] and empty["agentsAvgCeiling"] is None
    print("self-test PASS ceiling", r["ceiling"], "agents", agents)
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--root", default="/opt/ops-scripts/factory")
    p.add_argument("--input-file", help="JSON fixture {register,board,local}")
    p.add_argument("--now", help="ISO timestamp override (tests)")
    a = p.parse_args()
    if a.self_test:
        sys.exit(self_test())
    now = parse_ts(a.now) or datetime.now(timezone.utc)
    if a.input_file:
        fx = json.loads(Path(a.input_file).read_text())
        print(json.dumps(compute(fx.get("register") or {}, fx.get("board"),
                                 fx.get("local") or {}, now), ensure_ascii=False))
    else:
        print(json.dumps(compute(register_rows(), board_counts(),
                                 local_data(a.root), now), ensure_ascii=False))
