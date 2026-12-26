#!/usr/bin/env python3
"""Exercise the local Trainer HTTP bridge with stratified HU fixtures.

Use a dedicated Trainer instance. Input preparation and validation are excluded
from the timer. No external data, user history or real player cards are used.
"""
import argparse
from collections import Counter
from http.client import HTTPConnection
import hashlib
import json
import math
from pathlib import Path
import subprocess
import time
from benchmark import cases, EXE


def fixtures(seed):
    # Materialize the chip ledger before timing. The Trainer always puts BTN
    # in seat zero. This measures transport and reliability, not rule parity.
    queries = list(cases(seed))
    payload = "".join(json.dumps(dict(q, button=0)) + "\n" for _, _, q in queries)
    outputs = subprocess.check_output([str(EXE), "batch", "--seed", str(seed)],
                                      input=payload, text=True).splitlines()
    if len(outputs) != len(queries):
        raise ValueError("wrong number of fixtures")
    for (street, label, q), line in zip(queries, outputs):
        s = json.loads(line)["state"]
        assert s["street"] == street
        req = {k: s[k] for k in ("actor", "actions", "button", "bet", "stack", "pot", "board")}
        yield street, label, dict(req, hand=q["hand"]), s


def summary(rows):
    v = sorted(row["wall_ms"] for row in rows)
    return {"n": len(rows), "p50_ms": v[math.ceil(len(v)*.50)-1],
            "p95_ms": v[math.ceil(len(v)*.95)-1], "p99_ms": v[math.ceil(len(v)*.99)-1],
            "max_ms": max(v), "ge_3000": sum(x >= 3000 for x in v),
            "gt_10000": sum(x > 10000 for x in v),
            "http_status": dict(Counter(r["code"] for r in rows)),
            "sources": dict(Counter(r.get("source", "no_action") for r in rows)),
            "status": dict(Counter(r.get("status", "no_action") for r in rows))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--mode", choices=["base", "river", "hybrid", "shadow", "defense"], default="base")
    parser.add_argument("--seed", type=int, default=32781)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    rows = []
    token = time.time_ns()
    conn = HTTPConnection("127.0.0.1", args.port, timeout=10)
    with args.output.open("x") as log:
        for i, (street, label, q, state) in enumerate(fixtures(args.seed)):
            q.update(mode=args.mode, id=f"bench-{token}-{i}")
            start = time.perf_counter()
            conn.request("POST", "/api/hu100", json.dumps(q), {"Content-Type": "application/json"})
            reply = conn.getresponse()
            body = json.loads(reply.read())
            elapsed = round(1000 * (time.perf_counter() - start), 3)
            if reply.status == 200:
                assert set(body) == {"id", "event", "action", "source", "status", "ms"}
                assert body["id"] == q["id"] and body["event"] == len(q["actions"])
                a = body["action"]
                if a.startswith("r"):
                    assert "r" in state["legal"] and state["min_to"] <= int(a[1:]) <= state["max_to"]
                else:
                    assert a in state["legal"]
            row = dict(body, street=street, group=label, code=reply.status, wall_ms=elapsed)
            rows.append(row)
            log.write(json.dumps(row) + "\n")
            if len(rows) % 10 == 0:
                log.flush()
    conn.close()
    report = dict(seed=args.seed, mode=args.mode, all=summary(rows),
                  first_request_ms=rows[0]["wall_ms"],
                  fixture_engine_sha256=hashlib.sha256(EXE.read_bytes()).hexdigest())
    for i, key in enumerate(["preflop", "flop", "turn", "river"]):
        report[key] = summary([r for r in rows if r["street"] == i])
    print(json.dumps(report, indent=2))
    if any(r["code"] != 200 or r.get("source") == "emergency" for r in rows):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
