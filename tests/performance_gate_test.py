"""Offline checks for the fixed serial performance suite. No model required."""
import argparse
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import performance_gate as gate


class PerformanceGate(unittest.TestCase):
    def test_suite(self):
        cases = gate.fixtures()
        self.assertEqual(len(cases), 300)
        for street, _, q in cases:
            self.assertEqual(street, gate.replay(q)["street"])
        with patch.object(gate, "cases", return_value=cases[:-1]):
            with self.assertRaisesRegex(ValueError, "fixture drift"):
                gate.fixtures()

    def test_legality(self):
        state = gate.replay(dict(button=1, board="", actions=["r9800"]))
        self.assertEqual(state["min_to"], 10000)
        reply = dict(state=state, source="river_v3", status="not_requested", event=1,
                     scheduled=False, action="c", policy=[["c", 1]], footprint_mib=68)
        gate.validate(reply, state, "base")
        for bad in (dict(action="f"), dict(state=dict(state, min_to=9900)),
                    dict(policy=[["c", 1], ["r9900", 0]]), dict(policy=[["c", float("nan")]]),
                    dict(policy=[["c", .5], ["c", .5]]), dict(event=2)):
            with self.assertRaises(ValueError):
                gate.validate({**reply, **bad}, state, "base")

    def test_search_budget_is_not_caller_timeout(self):
        state = gate.replay(dict(button=0, board="As7d6c5h2h", actions=["c", "x"] + ["x"]*4))
        reply = dict(state=state, source="river_v3", status="timeout", event=6,
                     scheduled=True, action="x", policy=[["x", 1]], footprint_mib=80)
        row = dict(wall_ms=2400, street=3, **gate.validate(reply, state, "river"))
        self.assertFalse(gate.violations(row))
        self.assertEqual(gate.summarize([row])["coverage"], 0)
        with self.assertRaisesRegex(ValueError, "unverified search"):
            gate.validate(dict(reply, source="experimental_dcfr"), state, "river")

    def test_defense_gate(self):
        spots = gate.jam_fixtures()
        self.assertEqual(len(spots), 32)
        for _, _, request in spots:
            state = gate.replay(request)
            self.assertEqual(state["street"], 3)
            self.assertEqual(state["legal"], ["f","c"])
        reply = dict(state=state, source="experimental_dcfr", event=state["event"], action="c",
                     policy=[["c",1]], candidate=[["c",1]], footprint_mib=400,
                     scheduled=True, status="ok", gap_scope="pre_jam_parent",
                     approximate=False, gap_pct=.05, defense_before=dict(br_chips=50,jam_chips=0),
                     defense_after=dict(br_chips=25,jam_chips=-20))
        self.assertTrue(gate.validate(reply,state,"defense")["eligible"])
        for changes in (dict(scheduled=False),dict(approximate=True),dict(gap_scope="jam"),
                        dict(defense_after=dict(br_chips=55,jam_chips=-20)),
                        dict(defense_after=dict(br_chips=25,jam_chips=2))):
            with self.assertRaises(ValueError):
                gate.validate(dict(reply,**changes),state,"defense")
        fallback = dict(reply, source="river_v3", status="risk_rejected")
        self.assertFalse(gate.validate(fallback,state,"defense")["eligible"])

    def test_strict_limits(self):
        def failures(ms, street=2, source="river_v3", size=100):
            return gate.violations(dict(street=street, wall_ms=ms, source=source, footprint_mib=size))
        self.assertFalse(failures(2999.999))
        self.assertIn("complex_ge_3s", failures(3000))
        self.assertFalse(failures(10000, 0))
        self.assertIn("over_10s", failures(10000.001, 0))
        self.assertIn("emergency", failures(1, source="emergency"))
        self.assertIn("memory_over_budget", failures(1, size=8193))
        self.assertIn("memory_unavailable", failures(1, size=None))

    def test_timeout_on_truncated_frame(self):
        rd, wr = os.pipe()
        with os.fdopen(rd, "rb") as pipe, os.fdopen(wr, "wb") as sink:
            sink.write(b'{"event":')
            sink.flush()
            with self.assertRaises(TimeoutError):
                gate.read_reply(pipe, time.perf_counter() + .02)

    def test_invalid_engine_or_pin_fails(self):
        with tempfile.TemporaryDirectory() as f:
            engine = Path(f) / "fake"
            engine.write_text("#!/bin/sh\necho '{}'" + "\n")
            engine.chmod(0o700)
            args = argparse.Namespace(engine=engine, model=engine, mode="base", repeat=1,
                                      limit_ms=2550, threads=2, expected_model_sha256="invalid")
            report = gate.measure(args)
            self.assertFalse(report["passed"])
            self.assertIn("model hash mismatch", report["failures"])
            self.assertIsNone(report["cold_ms"])
            args.expected_model_sha256 = gate.digest(engine)
            report = gate.measure(args)
            self.assertFalse(report["passed"])
            self.assertIn("incomplete_suite", report["failures"])
            self.assertEqual(report["rows"][0]["status"], "invalid_reply")


if __name__ == "__main__":
    unittest.main()
