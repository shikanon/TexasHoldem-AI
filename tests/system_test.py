"""End-to-end checks of the real executable. Never signal an unrelated process."""
from pathlib import Path
import json
import os
import signal
import subprocess
import tempfile
import time
import unittest

HU = Path(__file__).resolve().parents[1]/"build/hu"


class Lines:
    def __init__(self, cmd, *flags):
        self.p = subprocess.Popen([str(HU), cmd, "--seed", "1234", *flags],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def query(self, **q):
        print(json.dumps(q), file=self.p.stdin, flush=True)
        return json.loads(self.p.stdout.readline())

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=6)
        self.p.stdout.close()


class System(unittest.TestCase):
    def table(self, *args):
        t = Lines("table", *args)
        self.addCleanup(t.close)
        return t

    def test_visibility_and_chip_accounting(self):
        t = self.table()
        score = 0
        for n in range(1,51):
            r = t.query(op="new")
            self.assertEqual((r["id"], r["button"]), (n, (n-1)%2))
            self.assertIn("error", t.query(op="act", id=n-1, event=r["event"], action="x"))
            self.assertEqual(t.query(op="state"), r)
            while True:
                self.assertEqual(r["pot"]+sum(r["stack"]), 20000)
                self.assertEqual(r["event"], len(r["actions"]))
                showdown = r["terminal"] and r["folded"]<0
                self.assertEqual(len(r["hands"][1]), 4 if showdown else 0)
                self.assertEqual("review" in r, showdown)
                if r["ai"]:
                    self.assertEqual(r["ai"]["source"], "river_v3")
                    self.assertNotIn("policy", r["ai"])
                if r["terminal"]: break
                self.assertEqual(len(r["board"]), [0,6,8,10][r["street"]])
                self.assertEqual(r["actor"], 0)
                a = "c" if "c" in r["legal"] else "x"
                if n%3 == 0 and "f" in r["legal"]: a="f"
                if n%5 == 0 and "r" in r["legal"]: a="r"+str(r["max_to"])
                r = t.query(op="act", id=n, event=r["event"], action=a)
            for entry in r.get("review",[]):
                self.assertEqual(r["actions"][entry["event"]],entry["action"])
                self.assertAlmostEqual(sum(p for _,p in entry["policy"]),1,places=6)
            score += r["net"]
            self.assertAlmostEqual(r["score_bb"],score/100)

    def test_table_watchdog(self):
        # Freeze just the coordinator created by this test and verify that the
        # dealer independently checks, drops the stale group, and can recover.
        t = self.table("--limit-ms","850")
        s = t.query(op="state")
        tree = subprocess.check_output(["ps","-axo","pid=,ppid=,command="],text=True)
        matches = [int(a) for a,b,c in (line.strip().split(None,2) for line in tree.splitlines()
                   if len(line.strip().split(None,2))==3)
                   if int(b)==t.p.pid and "--worker controller " in c]
        self.assertEqual(len(matches),1)
        os.kill(matches[0],signal.SIGSTOP)
        start = time.perf_counter()
        r = t.query(op="act",id=s["id"],event=0,action="c")
        elapsed = time.perf_counter()-start
        self.assertLess(elapsed,3.0)
        self.assertEqual(r["actions"][:2], ["c","x"])
        # The BB acts again on the flop. It must recover or safely check.
        self.assertFalse(r["terminal"])
        self.assertEqual(r["actor"],0)
        self.assertEqual(len(r["board"]),6)
        self.assertEqual(r,t.query(op="state"))
        # A single AI response with no immediate follow-up makes the
        # emergency visible to the caller.
        u=self.table("--limit-ms","650")
        u.query(op="state")
        child = subprocess.check_output(["ps","-axo","pid=,ppid=,command="], text=True)
        pids = [int(p[0]) for line in child.splitlines() for p in [line.split(None,2)]
                if len(p)==3 and int(p[1])==u.p.pid and "--worker controller " in p[2]]
        self.assertEqual(len(pids),1)
        os.kill(pids[0],signal.SIGSTOP)
        end=u.query(op="act",id=1,event=0,action="r250")
        self.assertEqual(end["actions"],["r250","f"])
        self.assertEqual(end["ai"]["status"],"controller_failed")
        self.assertEqual(end["net"],100)
        time.sleep(.05)
        self.assertEqual(u.query(op="new")["ai"]["source"],"river_v3")

    def test_rejection_and_resumption(self):
        t = Lines("batch")
        self.addCleanup(t.close)
        for q in [dict(hand="AsAs"), dict(hand="AsKd",board="2s3s4s"),
                  dict(hand="AsKd",actions=["r199"]),dict(hand="AsKd",actions=["f"]),
                  dict(hand="AsKd",button=.9), dict(hand="AsKd",button=4294967296),
                  dict(hand="AsKd",actor=1),dict(hand="AsKd",board="As3d8c",actions=["c","x"])]:
            self.assertIn("error",t.query(**q))
        self.assertEqual(t.query(hand="AsKd")["source"],"river_v3")

    def test_external_dealer(self):
        t = Lines("opponent", "--limit-ms", "2550")
        self.addCleanup(t.close)
        view = dict(id="test-27", button=0, actor=1, hand="AsKd", board="",
                    actions=["r237"], pot=337, stack=[9763,9900], bet=[237,100])
        result = t.query(**view)
        self.assertEqual(set(result), {"id","event","source","status","action","ms"})
        self.assertEqual((result["id"],result["event"],result["source"]), ("test-27",1,"river_v3"))
        for bad in [dict(other="QsQd"), dict(pot=338), dict(bet=[238,100]),
                    dict(stack=[9763,9899]), dict(actor=0), dict(board="2c3d4h"),
                    dict(id=""), dict(hand="AhKh"), dict(actions=["r199"])]:
            self.assertIn("error", t.query(**{**view, **bad}), bad)
        retry = t.query(**view)
        for k in set(result)-{"ms"}:
            self.assertEqual(retry[k], result[k])
        nxt = t.query(**{**view,"id":"test-28","hand":"AhKh"})
        self.assertEqual(nxt["source"], "river_v3")

    def test_unreachable_combo(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"range.json"
            path.write_text('[{"AsAd":1,"9c9h":1},{"AsKd":1}]')
            p=subprocess.run([str(HU),"solve","--board","2c3d4h8sTc","--hand","AsAd",
                              "--actions","c,x,x,x,x,x,r9900","--range",str(path)],
                             capture_output=True, text=True)
            self.assertNotEqual(p.returncode,0)
            self.assertIn("no compatible opponent",p.stderr)


if __name__=="__main__":
    unittest.main()
