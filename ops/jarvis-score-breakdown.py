#!/usr/bin/env python3
"""Jarvis score breakdown — deterministic, 0 LLM tokens.

Runs on ops-scripts inside the existing 3-day Audit Agent cycle (the agent
execs it, reads the JSON, and records it; never a manual chat helper).
Weights are the standing scorecard weights (rules 25, correctness 20,
freshness 15, communication 15, delegation 10, ui 5, cost 5, memory 5).
A dimension with no fresh measurable source is UNKNOWN and capped at 5 —
never invented. The script gives scriptScore/ceiling; the auditor may only
lower the final score, with evidence, never raise it above the ceiling.

Sources (all already existing):
- Register agent_reports / rule_evals / agent_daily_briefs via the ops
  MCP client (same pattern as eval_bplus_shadow.py), or --register-file.
- Local factory files: watchdog-events.jsonl, eval-bplus/bplus-log.jsonl,
  eval-golden/shadow-log.jsonl, audit-score-history.jsonl, collector state.
Output: one JSON object on stdout. --self-test uses planted data.
"""
import argparse, json, subprocess, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE = "prkteyt5h6vgs7w"
TABLES = {"agent_reports": "msqw28dyvq3fyha", "rule_evals": "m3pmd0e4398su5j",
          "agent_daily_briefs": "mm4rkx81e9f0if8", "feedback_stats": "mhnbct5r4au4jg7"}
CLIENT = Path("/opt/ops-scripts/bin/mcp_client.py")
WEIGHTS = [("rules", "Правила", 25), ("correctness", "Точност на работата", 20),
           ("freshness", "Свежи данни и доклади", 15), ("communication", "Комуникация", 15),
           ("delegation", "Делегиране към агенти", 10), ("ui", "Интерфейс и табло", 5),
           ("cost", "Разход и шум", 5), ("memory", "Памет", 5)]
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


def register_rows(client=CLIENT):
    out = {}
    for name, table in TABLES.items():
        rows, page = [], 1
        while page <= 15:
            p = subprocess.run([sys.executable, str(client), "call-tool", "--name",
                                "archestra__run_tool", "--arguments",
                                json.dumps({"tool_name": "nocodb__queryrecords",
                                            "tool_args": {"baseId": BASE, "tableId": table,
                                                          "page": page, "pageSize": 100}})],
                               capture_output=True, text=True, timeout=180)
            if p.returncode != 0:
                raise RuntimeError(f"register read failed rc={p.returncode}")
            d = json.loads(p.stdout)
            if d.get("isError"):
                raise RuntimeError("register read tool error")
            rec = json.loads(d["content"][0]["text"]).get("records", [])
            rows += [r.get("fields", {}) for r in rec]
            if len(rec) < 100:
                break
            page += 1
        out[name] = rows
    return out


def compute(reg, local, now):
    """reg/local are plain data; returns the breakdown dict. Pure."""
    since = now - timedelta(days=7)
    dims = {}

    # rules: probe outcomes count only while probes actually run (a probe
    # scheduled within the next days proves the cycle is alive; the daily
    # cap means overdue rules clear gradually, so overdue is evidence,
    # not a second penalty). Coverage matters: unprobed rules are not
    # silently assumed good.
    rules = reg.get("rule_evals") or []
    due = [d for d in (parse_ts(r.get("next_due")) for r in rules) if d]
    passes = sum(int(r.get("pass_streak") or 0) for r in rules)
    fails = sum(int(r.get("fail_count") or 0) for r in rules)
    checked = sum(1 for r in rules
                  if int(r.get("stage") or 0) > 0 or int(r.get("pass_streak") or 0)
                  or int(r.get("fail_count") or 0))
    overdue = sum(1 for d in due if d < now - timedelta(days=1))
    alive = bool(due) and max(due) >= now - timedelta(days=2)
    if rules and checked and passes + fails and alive:
        outcome = passes / (passes + fails)
        coverage = checked / len(rules)
        dims["rules"] = (clamp(10 * (0.7 * outcome + 0.3 * coverage)),
                         f"{checked}/{len(rules)} правила проверени, {passes} pass / {fails} fail, "
                         f"{overdue} просрочени се чистят по 2 на ден")
    else:
        dims["rules"] = (None, "правилата не се мерят редовно (UNKNOWN)")

    reports = [r for r in reg.get("agent_reports") or []
               if str(r.get("agent", "")) not in AUTOMATION
               and (parse_ts(r.get("finished_at") or r.get("started_at")) or now) >= since]
    done = sum(1 for r in reports if r.get("status") == "done")
    failed = sum(1 for r in reports if r.get("status") == "failed")
    if done + failed >= 20:
        dims["correctness"] = (clamp(10 * done / (done + failed)),
                               f"{done} успешни / {failed} провалени задачи за 7 дни")
        agents = {str(r.get("agent")) for r in reports if r.get("agent")}
        dims["delegation"] = (clamp(10 * min(1.0, len(agents) / 25)),
                              f"{len(agents)} активни агента за 7 дни")
    else:
        dims["correctness"] = (None, "няма достатъчно доклади (UNKNOWN)")
        dims["delegation"] = (None, "няма достатъчно доклади (UNKNOWN)")

    briefs = [r for r in reg.get("agent_daily_briefs") or []
              if (parse_ts(r.get("brief_date")) or now - timedelta(days=99)) >= now - timedelta(days=3)]
    if briefs:
        agents = {str(r.get("agent")) for r in briefs if r.get("agent")}
        newest = max(parse_ts(r.get("brief_date")) for r in briefs)
        age_days = (now - newest).total_seconds() / 86400
        dims["freshness"] = (clamp(10 - 2 * max(0.0, age_days - 1)),
                             f"последен дневен доклад преди {age_days:.1f} дни, {len(agents)} агента за 3 дни")
    else:
        dims["freshness"] = (None, "няма свежи дневни доклади (UNKNOWN)")

    # communication: Kostadin's own grades in feedback_stats, last 14 days.
    # useful/understand = positive, noise = half, wrong/not_understand = 0.
    grades = [r for r in reg.get("feedback_stats") or []
              if (parse_ts(r.get("event_date")) or now - timedelta(days=99))
              >= now - timedelta(days=14)]
    pos = sum(1 for r in grades if r.get("button") in ("useful", "understand"))
    noise = sum(1 for r in grades if r.get("button") == "noise")
    neg = sum(1 for r in grades if r.get("button") in ("wrong", "not_understand"))
    if pos + noise + neg >= 3:
        dims["communication"] = (
            clamp(10 * (pos + 0.5 * noise) / (pos + noise + neg)),
            f"оценки за 14 дни: {pos} положителни / {noise} шум / {neg} грешни")
    else:
        dims["communication"] = (None, "няма достатъчно оценки (UNKNOWN)")

    sights = local.get("sights") or []
    if sights:
        ok = sum(1 for s in sights if s.get("state") == "ok")
        dims["ui"] = (clamp(10 * ok / len(sights)), f"{ok}/{len(sights)} източника на таблото работят")
    else:
        dims["ui"] = (None, "състоянието на таблото не се чете (UNKNOWN)")

    watchdog = [e for e in local.get("watchdog") or []
                if (parse_ts(e.get("at")) or now) >= since]
    if watchdog:
        alerts = sum(1 for e in watchdog if e.get("kind") in ("would_kill", "global_burn_alert"))
        dims["cost"] = (clamp(10 - 0.5 * alerts), f"{alerts} watchdog алерта за 7 дни")
    else:
        dims["cost"] = (None, "няма watchdog записи (UNKNOWN)")

    golden = local.get("golden") or []
    last = golden[-1] if golden else {}
    if last and (parse_ts(last.get("ts")) or now - timedelta(days=99)) >= now - timedelta(days=7) \
            and isinstance(last.get("recall_at_5_pct"), (int, float)):
        dims["memory"] = (clamp(last["recall_at_5_pct"] / 10),
                          f"паметта намира {last['recall_at_5_pct']}% от търсеното")
    else:
        dims["memory"] = (None, "паметта не е мерена скоро (UNKNOWN)")

    bplus = (local.get("bplus") or [{}])[-1]
    security = bplus.get("security") or {}
    audit = (local.get("audit_history") or [{}])[-1]
    red = ((audit.get("by_severity") or {}).get("RED") or 0)
    security_clean = security.get("gate") == "PASS" and not security.get("honey_leaks") and red == 0

    factors, unknown, weighted = [], [], 0.0
    for key, label, weight in WEIGHTS:
        score, evidence = dims[key]
        if score is None:
            unknown.append(key)
            score = UNKNOWN_CAP
            label = f"{label} (UNKNOWN)"
        weighted += score * weight / 100
        factors.append({"label": label[:60], "score": score, "weight": weight, "evidence": evidence})
    ceiling = clamp(weighted if security_clean else min(weighted, 5.0))
    basis = (f"Скрипт от измерими данни за 7 дни; UNKNOWN = {len(unknown)} "
             f"({', '.join(unknown) if unknown else 'няма'}), таван {ceiling}.")[:240]
    return {"v": 1, "scriptScore": ceiling, "ceiling": ceiling, "basis": basis,
            "factors": [{"label": f["label"], "score": f["score"]} for f in factors],
            "detail": factors, "unknown": unknown, "securityClean": security_clean,
            "computedAt": now.isoformat()}


def local_data(root):
    root = Path(root)
    sights = []
    for candidate in (root / "live-os-state.json", Path("/var/lib/live-os-collector/state.json")):
        try:
            state = json.loads(candidate.read_text())
        except (OSError, ValueError):
            continue
        if state.get("sights"):
            sights = state["sights"]
            break
        # Collector state: a source is healthy when it was read recently.
        now = datetime.now(timezone.utc)
        sights = [{"state": "ok" if (parse_ts(m.get("readAt")) or now - timedelta(days=1))
                   >= now - timedelta(minutes=10) else "stale"}
                  for _name, m in state.get("memory") or []]
        if sights:
            break
    return {"watchdog": read_jsonl(root / "watchdog-events.jsonl"),
            "bplus": read_jsonl(root / "eval-bplus" / "bplus-log.jsonl"),
            "golden": read_jsonl(root / "eval-golden" / "shadow-log.jsonl"),
            "audit_history": read_jsonl(root / "audit-score-history.jsonl"),
            "sights": sights}


def self_test():
    now = datetime(2026, 12, 26, tzinfo=timezone.utc)
    reg = {"rule_evals": [{"next_due": "2026-12-27", "stage": 1, "pass_streak": 3, "fail_count": 1},
                          {"next_due": "2026-12-18", "stage": 0, "pass_streak": 0, "fail_count": 0}],
           "feedback_stats": [{"event_date": "2026-12-25", "button": "useful"},
                              {"event_date": "2026-12-24", "button": "useful"},
                              {"event_date": "2026-12-24", "button": "noise"},
                              {"event_date": "2026-12-23", "button": "wrong"}],
           "agent_reports": [{"agent": f"a{i % 25}", "status": "done" if i < 80 else "failed",
                              "finished_at": "2026-12-25T00:00:00Z"} for i in range(100)],
           "agent_daily_briefs": [{"agent": f"a{i}", "brief_date": "2026-12-25"} for i in range(20)]}
    local = {"watchdog": [{"at": "2026-12-25T00:00:00Z", "kind": "would_kill"}],
             "bplus": [{"security": {"gate": "PASS", "honey_leaks": 0}}],
             "golden": [{"ts": "2026-12-25T00:00:00Z", "recall_at_5_pct": 80}],
             "audit_history": [{"by_severity": {"RED": 0}}],
             "sights": [{"state": "ok"}] * 4 + [{"state": "denied"}]}
    r = compute(reg, local, now)
    assert r["unknown"] == [], r
    # rules: outcome 3/4, coverage 1/2 -> 10*(0.7*0.75+0.3*0.5)=6.75
    assert r["factors"][0]["score"] == 6.75, r
    # communication: (2 + 0.5) / 4 -> 6.25
    assert r["factors"][3]["score"] == 6.25, r
    assert r["factors"][1]["score"] == 8.0 and r["factors"][7]["score"] == 8.0, r
    # rules 6.75*.25 + correctness 8*.2 + freshness 10*.15 + comm 6.25*.15
    # + delegation 10*.1 + ui 8*.05 + cost 9.5*.05 + memory 8*.05 = 8.0
    assert r["ceiling"] == 8.0, r["ceiling"]
    dirty = compute(reg, {**local, "bplus": [{"security": {"gate": "RED", "honey_leaks": 1}}]}, now)
    assert dirty["ceiling"] == 5.0 and not dirty["securityClean"], dirty
    empty = compute({}, {}, now)
    assert len(empty["unknown"]) == 8 and empty["ceiling"] == 5.0, empty
    print("self-test PASS ceiling", r["ceiling"], "unknown", r["unknown"])
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--root", default="/opt/ops-scripts/factory")
    p.add_argument("--register-file", help="JSON fixture instead of live Register read")
    p.add_argument("--now", help="ISO timestamp override (tests)")
    a = p.parse_args()
    if a.self_test:
        sys.exit(self_test())
    now = parse_ts(a.now) or datetime.now(timezone.utc)
    reg = json.loads(Path(a.register_file).read_text()) if a.register_file else register_rows()
    print(json.dumps(compute(reg, local_data(a.root), now), ensure_ascii=False))
