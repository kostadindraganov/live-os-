#!/usr/bin/env python3
"""Brain score breakdown — deterministic, 0 LLM tokens.

Same model as jarvis-score-breakdown.py: runs on ops-scripts inside the
existing 3-day Audit Agent cycle (the agent execs it, reads the JSON and
records it; never a manual chat helper). The script gives
scriptScore/ceiling; the auditor may only lower the final Brain score,
with evidence, never raise it above the ceiling. A dimension with no
fresh measurable source is UNKNOWN and capped at 5 — never invented.
Scale 0-10 per factor; 8 = works and is measured.

Weights: golden recall 35 (the direct quality measure), held-out 15
(generalisation, not memorised answers), recall latency vs the 8s gate
15, brain_queue backlog 15 (freshness of what enters), Brain Miner
success 10 (the writer path), errors/leaks 10.

Sources (all already existing):
- eval-golden/shadow-log.jsonl (golden 30 + held-out subset, leak flags)
- brain-latency.jsonl {ts, p95_s} — refreshed by --measure-latency
  (5 fixed English recall queries timed through the ops MCP client)
- Register brain_queue / agent_reports via the ops MCP client, or
  --register-file fixture.
Output: one JSON object on stdout. --self-test uses planted data.
"""
import argparse, json, subprocess, sys, time
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE = "prkteyt5h6vgs7w"
TABLES = {"brain_queue": "mgxwvoog9rv467m", "agent_reports": "msqw28dyvq3fyha"}
CLIENT = Path("/opt/ops-scripts/bin/mcp_client.py")
WEIGHTS = [("golden", "Golden recall", 35), ("heldout", "Held-out recall", 15),
           ("latency", "Скорост на recall", 15), ("queue", "Опашка brain_queue", 15),
           ("miner", "Brain Miner", 10), ("errors", "Грешки и течове", 10)]
UNKNOWN_CAP = 5.0
LATENCY_GATE_S = 8.0
LATENCY_QUERIES = [
    "Brain Gate rule important material brain_queue",
    "Voyage embeddings free voyage-4 only",
    "secret scan before GitHub push",
    "Archestra agents org scope never personal",
    "backup retention max two",
]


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


def measure_latency(root, client=CLIENT):
    """Time 5 fixed recall queries; append {ts,p95_s,samples} and return it."""
    samples = []
    for q in LATENCY_QUERIES:
        t0 = time.monotonic()
        p = subprocess.run([sys.executable, str(client), "call-tool", "--name",
                            "archestra__run_tool", "--arguments",
                            json.dumps({"tool_name": "hindsight__recall",
                                        "tool_args": {"query": q, "max_tokens": 800}})],
                           capture_output=True, text=True, timeout=120)
        if p.returncode != 0 or json.loads(p.stdout).get("isError"):
            raise RuntimeError("recall latency probe failed")
        samples.append(round(time.monotonic() - t0, 2))
    samples.sort()
    p95 = samples[min(len(samples) - 1, int(0.95 * len(samples)))]
    row = {"ts": datetime.now(timezone.utc).isoformat(), "p95_s": p95, "samples": samples}
    with open(Path(root) / "brain-latency.jsonl", "a") as f:
        f.write(json.dumps(row) + "\n")
    return row


def compute(reg, local, now):
    """reg/local are plain data; returns the breakdown dict. Pure."""
    dims = {}
    golden_rows = local.get("golden") or []
    last = golden_rows[-1] if golden_rows else {}
    g_ts = parse_ts(last.get("ts"))
    g_age = (now - g_ts).total_seconds() / 86400 if g_ts else None
    fresh = g_age is not None and g_age <= 7
    stale = g_age is not None and 7 < g_age <= 14
    if last and (fresh or stale) and isinstance(last.get("recall_at_5_pct"), (int, float)):
        score = last["recall_at_5_pct"] / 10
        note = f"golden {last.get('pass')}/{last.get('n')} = {last['recall_at_5_pct']}% на {str(last.get('ts'))[:10]}"
        if stale:
            score = min(score, 6.0)
            note += " (старо измерване, таван 6)"
        dims["golden"] = (clamp(score), note)
        ho = [r for r in last.get("results") or [] if r.get("holdout")]
        if ho:
            hp = sum(1 for r in ho if r.get("result") == "PASS")
            hs = 10 * hp / len(ho)
            if stale:
                hs = min(hs, 6.0)
            dims["heldout"] = (clamp(hs), f"held-out {hp}/{len(ho)} на {str(last.get('ts'))[:10]}")
        else:
            dims["heldout"] = (None, "няма held-out в golden записа (UNKNOWN)")
    else:
        dims["golden"] = (None, "golden не е мерен скоро (UNKNOWN)")
        dims["heldout"] = (None, "golden не е мерен скоро (UNKNOWN)")

    lat_rows = local.get("latency") or []
    lat = lat_rows[-1] if lat_rows else {}
    lat_ts = parse_ts(lat.get("ts"))
    if lat and lat_ts and (now - lat_ts) <= timedelta(days=7) \
            and isinstance(lat.get("p95_s"), (int, float)):
        p95 = lat["p95_s"]
        # 8s gate = 8.0; every second under the gate +0.5, over it -1/s.
        score = 8.0 + 0.5 * (LATENCY_GATE_S - p95) if p95 <= LATENCY_GATE_S \
            else 8.0 - (p95 - LATENCY_GATE_S)
        dims["latency"] = (clamp(score),
                           f"recall p95 {p95}s срещу gate {LATENCY_GATE_S:.0f}s на {str(lat.get('ts'))[:10]}")
    else:
        dims["latency"] = (None, "скоростта на recall не е мерена скоро (UNKNOWN)")

    queue = reg.get("brain_queue")
    if queue is None:
        dims["queue"] = (None, "brain_queue не се чете (UNKNOWN)")
        dims["errors"] = (None, "грешките не се четат (UNKNOWN)")
    else:
        open_rows = [r for r in queue
                     if str(r.get("status", "")).lower()
                     not in ("done", "processed", "rejected", "skipped")]
        # Age from CreatedAt (row birth); `created` is the content date and
        # can be months older than the queue entry itself.
        ages = [(now - d).total_seconds() / 86400 for d in
                (parse_ts(r.get("CreatedAt") or r.get("created")) for r in open_rows) if d]
        oldest = max(ages) if ages else 0.0
        score = 10 - 0.2 * len(open_rows) - 0.5 * max(0.0, oldest - 2)
        dims["queue"] = (clamp(score),
                         f"{len(open_rows)} отворени в опашката, най-стар {oldest:.1f} дни")
        failed = sum(1 for r in queue
                     if str(r.get("status", "")).lower() in ("failed", "error", "diskfull"))
        leaks = last.get("leak_flags_total") if last else None
        snap_err = last.get("snapshot_error") if last else None
        if leaks is None and not last:
            dims["errors"] = (None, "няма golden запис за течове (UNKNOWN)")
        else:
            score = 10 - 1.0 * failed - 2.0 * (leaks or 0) - (2.0 if snap_err else 0)
            dims["errors"] = (clamp(score),
                              f"{failed} провалени в опашката, {leaks or 0} leak флага в golden")

    reports = [r for r in reg.get("agent_reports") or []
               if str(r.get("agent", "")).lower() in ("brain-miner", "brain miner")
               and (parse_ts(r.get("finished_at") or r.get("started_at")) or now)
               >= now - timedelta(days=14)]
    done = sum(1 for r in reports if r.get("status") == "done")
    failed = sum(1 for r in reports if r.get("status") == "failed")
    if done + failed >= 3:
        dims["miner"] = (clamp(10 * done / (done + failed)),
                         f"Brain Miner {done} успешни / {failed} провалени за 14 дни")
    else:
        dims["miner"] = (None, "няма достатъчно Brain Miner доклади (UNKNOWN)")

    factors, unknown, weighted = [], [], 0.0
    for key, label, weight in WEIGHTS:
        score, evidence = dims[key]
        if score is None:
            unknown.append(key)
            score = UNKNOWN_CAP
            label = f"{label} (UNKNOWN)"
        weighted += score * weight / 100
        factors.append({"label": label[:60], "score": score, "weight": weight, "evidence": evidence})
    ceiling = clamp(weighted)
    basis = (f"Скрипт от измерими Brain данни; UNKNOWN = {len(unknown)} "
             f"({', '.join(unknown) if unknown else 'няма'}), таван {ceiling}.")[:240]
    return {"v": 1, "scriptScore": ceiling, "ceiling": ceiling, "basis": basis,
            "factors": [{"label": f["label"], "score": f["score"]} for f in factors],
            "detail": factors, "unknown": unknown,
            "goldenAt": last.get("ts") if last else None,
            "computedAt": now.isoformat()}


def local_data(root):
    root = Path(root)
    return {"golden": read_jsonl(root / "eval-golden" / "shadow-log.jsonl"),
            "latency": read_jsonl(root / "brain-latency.jsonl")}


def self_test():
    now = datetime(2026, 12, 26, tzinfo=timezone.utc)
    reg = {"brain_queue": [{"status": "queued", "CreatedAt": "2026-12-25T00:00:00Z",
                            "created": "2026-07-03T00:00:00Z"},
                           {"status": "skipped", "CreatedAt": "2026-12-23T00:00:00Z"},
                           {"status": "done", "CreatedAt": "2026-12-20T00:00:00Z"}],
           "agent_reports": [{"agent": "brain-miner", "status": "done",
                              "finished_at": "2026-12-25T00:00:00Z"}] * 9 +
                            [{"agent": "brain-miner", "status": "failed",
                              "finished_at": "2026-12-24T00:00:00Z"}]}
    local = {"golden": [{"ts": "2026-12-26T00:00:00Z", "pass": 24, "n": 30,
                         "recall_at_5_pct": 80.0, "leak_flags_total": 0,
                         "snapshot_error": None,
                         "results": [{"holdout": True, "result": "PASS"}] * 3 +
                                    [{"holdout": True, "result": "FAIL"}]}],
             "latency": [{"ts": "2026-12-26T00:00:00Z", "p95_s": 6.0}]}
    r = compute(reg, local, now)
    assert r["unknown"] == [], r
    scores = {f["label"]: f["score"] for f in r["detail"]}
    assert scores["Golden recall"] == 8.0 and scores["Held-out recall"] == 7.5, scores
    assert scores["Скорост на recall"] == 9.0, scores  # 8 + 0.5*(8-6)
    assert scores["Brain Miner"] == 9.0 and scores["Грешки и течове"] == 10.0, scores
    # 8*.35+7.5*.15+9*.15+9.8*.15+9*.1+10*.1 = 8.645 -> 8.64 (queue 10-0.2=9.8)
    assert r["ceiling"] == 8.64, r["ceiling"]
    stale = compute(reg, {**local, "golden": [{**local["golden"][0],
                                               "ts": "2026-12-16T00:00:00Z"}]}, now)
    assert stale["detail"][0]["score"] == 6.0, stale  # stale golden capped
    empty = compute({}, {}, now)
    assert len(empty["unknown"]) == 6 and empty["ceiling"] == 5.0, empty
    print("self-test PASS ceiling", r["ceiling"], "unknown", r["unknown"])
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--root", default="/opt/ops-scripts/factory")
    p.add_argument("--register-file", help="JSON fixture instead of live Register read")
    p.add_argument("--measure-latency", action="store_true",
                   help="time 5 fixed recall queries first, append brain-latency.jsonl")
    p.add_argument("--now", help="ISO timestamp override (tests)")
    a = p.parse_args()
    if a.self_test:
        sys.exit(self_test())
    if a.measure_latency:
        measure_latency(a.root)
    now = parse_ts(a.now) or datetime.now(timezone.utc)
    reg = json.loads(Path(a.register_file).read_text()) if a.register_file else register_rows()
    print(json.dumps(compute(reg, local_data(a.root), now), ensure_ascii=False))
