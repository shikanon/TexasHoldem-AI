#!/usr/bin/env python3
"""One warm serial HU100 stream and a separately timed cold first decision.

Use --engine FILE --model FILE --mode base --output NEW.json. Run without a
concurrent arena or training job. Compare protocol_sha256 and host before
comparing timings. A sampled pass is not a soak test or a real-time proof.
"""
import argparse
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import select
import signal
import subprocess
import sys
import time

from benchmark import cases


SCHEMA = "hu100-performance-v1"
SEED = 32781
SUITE = "497dba2abc2bb91628a609e12558d75eff05f3a187d7731febac5fba87b823da"
JAMS = Path(__file__).resolve().parents[1]/"tests/defense_spots.json"
JAM_SHA = "9e739da4d8b626b806fac2a6a30c4b6c5cf11eaac614d8a8ea1e01fc803c1df4"
COLD = (0, "cold", dict(button=0, hand="AsAh", board="", actions=[]))
STREETS = ("preflop", "flop", "turn", "river")
DEADLINE_MS = 10000
COMPLEX_MS = 3000
MAX_MIB = 8192


def check(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def fixtures():
    warm = list(cases(SEED))
    check(fingerprint([COLD, *warm]) == SUITE, "fixture drift, review cases and version the suite")
    return warm


def jam_fixtures():
    check(digest(JAMS) == JAM_SHA, "river defense fixture drift")
    rows = json.loads(JAMS.read_bytes())
    check(len({q["id"] for q in rows}) == len(rows) == 32, "duplicate or missing jam fixtures")
    return [(3, "jam/" + q.pop("id"), q) for q in rows]


def host():
    info = dict(machine=platform.machine(), platform=platform.platform(),
                python=platform.python_version(), logical_cpus=os.cpu_count())
    if sys.platform == "darwin":
        for name, key in (("cpu", "machdep.cpu.brand_string"), ("memory_bytes", "hw.memsize")):
            result = subprocess.run(["sysctl", "-n", key], capture_output=True, text=True)
            if result.returncode == 0:
                info[name] = result.stdout.strip() if name == "cpu" else int(result.stdout)
    return info


def replay(q):
    """Independent HU100 accounting for the pinned nonterminal public prefixes."""
    actor = q["button"]
    bet = [100, 100]
    bet[actor] = 50
    cap, step, street, first = 10000, 100, 0, True
    for token in q["actions"]:
        other = 1 - actor
        if token.startswith("r"):
            amount = int(token[1:])
            check(bet[other] < amount <= cap and amount >= min(cap, bet[other]+step), "bad raise")
            step = max(step, amount - bet[other])
            bet[actor] = amount
        else:
            check(token == ("x" if bet[other] == bet[actor] else "c"), "bad prefix")
            bet[actor] = bet[other]
            if not first:
                cap -= bet[actor]
                bet = [0, 0]
                street += 1
                check(cap > 0 and street <= 3, "terminal prefix")
                actor, step, first = 1 - q["button"], 100, True
                continue
        actor, first = other, False
    call = bet[1-actor] - bet[actor]
    legal = ["f", "c"] if call else ["x"]
    if bet[1-actor] < cap:
        legal.append("r")
    return dict(button=q["button"], board=q["board"], actions=q["actions"], actor=actor,
                street=street, event=len(q["actions"]), terminal=False, bet=bet, call=call,
                pot=2*(10000-cap)+sum(bet), stack=[cap-b for b in bet], legal=legal,
                min_to=min(cap, bet[1-actor]+step), max_to=cap)


def validate_dist(policy, expected):
    check(isinstance(policy, list) and 1 <= len(policy) <= 32, "invalid policy size")
    dist = {}
    for token, p in policy:
        if re.fullmatch("r[1-9][0-9]{0,4}", token):
            check("r" in expected["legal"] and expected["min_to"] <= int(token[1:]) <= expected["max_to"],
                  "illegal raise")
        else:
            check(token in ("x", "f", "c") and token in expected["legal"], "illegal action")
        check(type(p) in (int, float) and 0 <= p <= 1 and token not in dist, "invalid probability")
        dist[token] = p
    check(abs(math.fsum(dist.values()) - 1) <= 1e-6, "invalid distribution")
    return dist


def validate(reply, expected, mode):
    check(isinstance(reply, dict) and "state" in reply, "no decision")
    check(all(reply["state"][k] == v for k, v in expected.items()), "public state mismatch")
    check(reply["event"] == expected["event"], "stale decision")
    dist = validate_dist(reply["policy"], expected)
    check(dist.get(reply["action"], 0) > 0, "invalid sample")
    scheduled = mode != "base" and (expected["street"] == 3 or (expected["street"] == 2 and mode not in ("river", "plan", "robust", "multi")))
    if mode == "defense":
        scheduled = expected["street"] == 3 and expected["legal"] == ["f", "c"]
    check(reply["scheduled"] is scheduled, "unexpected search schedule")
    source, status = reply["source"], reply["status"]
    check(source in ("river_v3", "experimental_dcfr", "emergency"), "unknown source")
    check(isinstance(status, str) and status, "missing status")
    if source != "emergency":
        check((status != "not_requested") == scheduled, "inconsistent search status")
    if "candidate" in reply:
        validate_dist(reply["candidate"], expected)
    eligible = (scheduled and status == "ok" and "candidate" in reply and
                reply.get("approximate") is False and 0 <= reply.get("gap_pct", -1) <= .3)
    if mode == "multi" and source == "experimental_dcfr":
        approx = status == "ok_multi_approx"
        check(reply.get("approximate") is approx and reply.get("multi_off")==int(approx),
              "invalid approximate history")
        eligible = scheduled and status in ("ok","ok_multi_approx") and "candidate" in reply and 0 <= reply.get("gap_pct",-1) <= .3
    if source == "experimental_dcfr":
        if mode in ("plan","robust","multi"):
            check(reply.get("gap_scope") in ("river_root","locked_river_root") and
                  reply.get("plan_solves",0)>0 and reply.get("locked",-1)>=0,
                  "missing public plan diagnostics")
        if mode == "defense":
            check(reply.get("gap_scope") == "pre_jam_parent", "wrong defense scope")
            before, after = reply["defense_before"], reply["defense_after"]
            check(after["br_chips"] < before["br_chips"] and
                  after["jam_chips"] <= before["jam_chips"] + 1e-7, "defense risk increased")
        check(mode in ("river", "hybrid", "defense", "plan", "robust", "multi") and eligible and reply["candidate"] == reply["policy"],
              "unverified search adopted")
    size = reply["footprint_mib"]
    check(type(size) is int and size >= 0, "bad memory sample")
    return dict(source=source, status=status, action=reply["action"], scheduled=scheduled,
                eligible=eligible and (mode == "shadow" or source == "experimental_dcfr"),
                footprint_mib=size or None)


def read_reply(pipe, end):
    data = bytearray()
    while True:
        remaining = end - time.perf_counter()
        if remaining <= 0 or not select.select([pipe], [], [], remaining)[0]:
            raise TimeoutError("decision deadline")
        chunk = os.read(pipe.fileno(), 65536)
        check(chunk, "engine disconnected")
        data.extend(chunk)
        check(len(data) <= 65536, "oversize response")
        if b"\n" in chunk:
            check(data.endswith(b"\n") and data.count(b"\n") == 1, "unexpected extra response")
            return json.loads(data)


def summarize(rows):
    times = sorted(r["wall_ms"] for r in rows)
    def q(p):
        return times[math.ceil(len(times)*p)-1] if times else None
    scheduled = sum(r.get("scheduled", False) for r in rows)
    eligible = sum(r.get("eligible", False) and r["wall_ms"] < COMPLEX_MS for r in rows)
    sources = Counter(r.get("source", "no_action") for r in rows)
    return dict(n=len(rows), p50_ms=q(.5), p95_ms=q(.95), p99_ms=q(.99), max_ms=q(1),
                ge_3000=sum(t >= COMPLEX_MS for t in times), gt_10000=sum(t > DEADLINE_MS for t in times),
                sampled_peak_mib=max((r["footprint_mib"] for r in rows if r.get("footprint_mib")), default=None),
                sources=dict(sources), status=dict(Counter(r.get("status", "invalid") for r in rows)),
                scheduled=scheduled, eligible=eligible, adopted=sources["experimental_dcfr"],
                coverage=eligible/scheduled if scheduled else None)


def violations(row):
    reasons = []
    if row["wall_ms"] > DEADLINE_MS:
        reasons.append("over_10s")
    if row["street"] >= 2 and row["wall_ms"] >= COMPLEX_MS:
        reasons.append("complex_ge_3s")
    if row.get("source") == "emergency":
        reasons.append("emergency")
    if row.get("footprint_mib") is None:
        reasons.append("memory_unavailable")
    elif row["footprint_mib"] > MAX_MIB:
        reasons.append("memory_over_budget")
    return reasons


def measure(args):
    warm = fixtures()
    include_jams = args.mode == "defense" or getattr(args,"include_defense",False)
    if include_jams:
        warm += jam_fixtures()
    context = host()
    model_hash = digest(args.model)
    engine_hash = digest(args.engine)
    protocol = dict(schema=SCHEMA, suite_sha256=SUITE, seed=SEED, threads=args.threads,
                    limit_ms=args.limit_ms, repeat=args.repeat, script_sha256=digest(Path(__file__)),
                    deadline_ms=DEADLINE_MS, complex_lt_ms=COMPLEX_MS, max_sampled_mib=MAX_MIB)
    if include_jams:
        protocol["extra_jams_sha256"] = JAM_SHA
    report = dict(**protocol, protocol_sha256=fingerprint(protocol), host=context, mode=args.mode,
                  engine_sha256=engine_hash, model_sha256=model_hash, load_before=os.getloadavg(),
                  model_check="Explicit --model path hashed before/after. No in-process weight attestation.",
                  scope="Serial batch wall time through JSON parsing. Complex = all turn/river inputs. "
                        "First response includes process launch and warmup. Footprint sampled per decision.")
    cmd = [str(args.engine), "batch", "--mode", args.mode, "--model", str(args.model),
           "--limit-ms", str(args.limit_ms), "--threads", str(args.threads), "--seed", str(SEED)]
    rows, failures = [], []
    cold_ms = None
    p = None
    try:
        check(args.expected_model_sha256 in (None, model_hash), "model hash mismatch")
        expected = [replay(q) for _, _, q in [COLD, *warm]]
        start = time.perf_counter()
        p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, start_new_session=True)
        for i, (street, label, q) in enumerate([COLD] + warm*args.repeat):
            index = (i-1) % len(warm) if i else -1
            row = dict(index=index, street=street, group=label, repeat=(i-1)//len(warm) if i else -1)
            if i:
                start = time.perf_counter()
            try:
                p.stdin.write(json.dumps(q).encode()+b"\n")
                p.stdin.flush()
                reply = read_reply(p.stdout, start + DEADLINE_MS/1000)
                row["wall_ms"] = 1000*(time.perf_counter()-start)
                row.update(validate(reply, expected[index+1], args.mode))
            except (OSError, ValueError, TypeError, KeyError, IndexError, OverflowError) as exc:
                row.setdefault("wall_ms", 1000*(time.perf_counter()-start))
                row["status"] = "no_reply_timeout" if isinstance(exc, TimeoutError) else "invalid_reply"
                row["error"] = str(exc)[:180]
                failures.append(f"{i}: {row['status']} {row['error']}")
            if i == 0:
                cold_ms = row["wall_ms"]
            rows.append(row)
            failures.extend(f"{i}: {reason}" for reason in violations(row))
            if "error" in row:
                break
        if not rows[-1].get("error") and len(rows) == 1 + len(warm)*args.repeat:
            p.stdin.close()
            check(p.wait(timeout=3) == 0, "unclean engine exit")
            os.set_blocking(p.stdout.fileno(), False)
            check(os.read(p.stdout.fileno(), 1) == b"", "unexpected extra response or open pipe")
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        failures.append(str(exc))
    finally:
        if p is not None:
            try:
                p.stdin.close()
            except BrokenPipeError:
                pass
            try:
                p.wait(timeout=.1)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except PermissionError:
                    p.kill()
                except ProcessLookupError:
                    pass
                p.wait(timeout=2)
            p.stdout.close()
    if len(rows) != 1 + len(warm)*args.repeat:
        failures.append("incomplete_suite")
    try:
        if digest(args.engine) != engine_hash or digest(args.model) != model_hash:
            failures.append("engine_or_model_changed")
    except OSError:
        failures.append("engine_or_model_missing")
    measured = rows[1:]
    streets = {s: summarize([r for r in measured if r["street"] == i]) for i, s in enumerate(STREETS)}
    if include_jams:
        report["river_jams"] = summarize([r for r in measured if r["group"].startswith("jam/")])
    coverage = [s["coverage"] for s in streets.values() if s["scheduled"]]
    report.update(passed=not failures, failures=failures, load_after=os.getloadavg(), rows=rows,
                  cold_ms=cold_ms, warm=summarize(measured), by_street=streets,
                  complex=summarize([r for r in measured if r["street"] >= 2]),
                  normal=summarize([r for r in measured if r["street"] < 2]),
                  sampled_peak_mib=summarize(rows)["sampled_peak_mib"],
                  search_coverage_target_met=min(coverage) >= .95 if coverage and not failures else None)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--expected-model-sha256")
    parser.add_argument("--mode", choices=("base", "hybrid", "river", "shadow", "defense", "plan", "robust", "multi"), default="base")
    parser.add_argument("--include-defense", action="store_true", help="append the 32 frozen river jam positions")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--limit-ms", type=int, default=2550)
    args = parser.parse_args()
    args.engine = args.engine.resolve()
    args.model = args.model.resolve()
    if args.repeat < 1 or not 1 <= args.threads <= 8 or not 50 <= args.limit_ms <= 2850:
        parser.error("expected positive repeats, 1..8 threads and 50..2850 ms")
    try:
        with args.output.open("x") as f:
            report = measure(args)
            json.dump(report, f, indent=2, allow_nan=False)
            f.write("\n")
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps({k: report[k] for k in ("passed", "failures", "cold_ms", "warm", "complex")}))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
