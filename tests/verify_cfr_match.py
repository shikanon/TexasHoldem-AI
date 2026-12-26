"""Re-deal and replay both seats of a CFR arena log in upstream Hand + Rust pokers.

clang++ -O2 -std=c++20 -Iinclude -isystem .local/include tests/cfr_deals.cpp build/game.o build/common.o -o build/cfr_deals
.local/cfr-env/bin/python -B tests/verify_cfr_match.py .local/cfr-match-v053 --workers 4

The upstream engine checks every action and payout. On sampled deals we also
reconstruct each bridge input and compare its observation with Hand.observe().
No model is loaded here. This does not verify the policy's action probabilities.
"""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from dataclasses import fields, replace
from hashlib import sha256
from importlib.machinery import EXTENSION_SUFFIXES
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from cfr_download import COMMIT, SOURCE_DIR, TAG, digest as file_hash, verify_source
from cfr_bridge import native_menu, observation

verify_source()
sys.path.insert(0, str(SOURCE_DIR))
import pokers
from src.game.hand import Hand, Table
from src.game.observation import BoardDealt, HandFinished
from src.game.types import Action, ActionKind
from src.policies.hu100_bundle import RELEASES

TABLE = Table(("p0", "p1"), (10000, 10000))
PACK = tuple(r + s for r in "23456789TJQKA" for s in "cdhs")
STREETS = ("preflop", "flop", "turn", "river")
SIMPLE = {"f": Action(ActionKind.FOLD), "x": Action(ActionKind.CHECK), "c": Action(ActionKind.CALL)}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def decode(token):
    if token in SIMPLE:
        return SIMPLE[token]
    require(re.fullmatch(r"r[1-9][0-9]{0,4}", token), f"unknown action {token!r}")
    return Action(ActionKind.RAISE, int(token[1:]))


def check_view(native, actions):
    view = observation(dict(button=0, hand="".join(native.hole_cards),
                            board="".join(native.board), actions=actions))
    # HandStarted in the bridge omits optional seat metadata. replay() fills
    # the same defaults in the public view. Materialize them for history too.
    start = replace(view.history[0], seat_numbers=view.seat_numbers,
                    table_seats=view.table_seats, capacity=view.capacity)
    view = replace(view, history=(start, *view.history[1:]))
    if view != native:
        diff = [f.name for f in fields(view) if getattr(view, f.name) != getattr(native, f.name)]
        raise ValueError(f"bridge/native observation mismatch in {diff}: {view!r} vs {native!r}")


def play(game, row, seat, board, sample, fixture, counts, menu=False):
    require(row["seat"] == seat, "wrong seat")
    own, theirs = [], []
    for k, token in enumerate(row["actions"]):
        try:
            require(not game.finished, "action after terminal state")
            view = game.observe(game.actor)
            action = decode(token)
            if sample:
                check_view(view, row["actions"][:k])
                counts["sampled_" + view.street.value] += 1
            if game.actor == seat:
                if menu:
                    require(any(c.action == action for c in native_menu(view)), "outside shared menu")
                own.append(k)
            else:
                theirs.append((k, STREETS.index(view.street.value)))
                require(any(c.action == action for c in native_menu(view)), "outside CFR action menu")
            game = game.apply(action)
        except Exception as exc:
            raise ValueError(f"event {k} ({token}): {exc}") from exc
    require(game.finished and isinstance(game.events[-1], HandFinished), "unfinished hand")
    end = game.events[-1]
    dealt = tuple(c for e in game.events if isinstance(e, BoardDealt) for c in e.cards)
    require(dealt == board[:len(dealt)] and (not end.showdown or dealt == board), "bad runout")
    net = end.stacks[seat] - TABLE.stacks[seat]
    require(sum(end.stacks) == sum(TABLE.stacks), "chips not conserved")
    require(type(row["net"]) is int and row["net"] == net, f'logged {row["net"]} vs engine {net}')
    require([d[0] for d in row["decisions"]] == own, "wrong hero action indices")
    trace = row["cfr_trace"]
    require([(d["event"], d["street"]) for d in trace] == theirs, "wrong CFR actors or streets")
    modes = Counter(d["mode"] for d in trace)
    valid = {"synthetic_menu"} if fixture else {"exact", "translated", "uniform"}
    require(modes.keys() <= valid, "unknown external policy mode")
    fallback = modes["synthetic_menu"] + modes["uniform"]
    require(row["cfr_fallbacks"] == fallback, "wrong fallback count")
    counts.update(modes)
    counts["fallback"] += fallback
    counts["net_chips"] += net
    counts["hands"] += 1
    counts["actions"] += len(own) + len(theirs)
    counts["hero_actions"] += len(own)
    counts["cfr_actions"] += len(theirs)
    counts["showdowns" if end.showdown else "folds"] += 1
    counts["win" if net > 0 else "loss" if net < 0 else "tie"] += 1


def replay_batch(batch):
    counts = Counter()
    for index, line, deal, sample, fixture, menu in batch:
        seat = None
        try:
            row = json.loads(line)
            number, *cards = deal.split()
            require(int(number) == row["index"] == index, "deal sequence mismatch")
            h0, h1, board = [tuple(re.findall("..", s)) for s in cards]
            # pokers deals clockwise from the big blind, one card per round,
            # then the public runout in sequence without burning cards.
            prefix = (h1[0], h0[0], h1[1], h0[1], *board)
            require(len(prefix) == len(set(prefix)) == 9, "invalid deal")
            deck = prefix + tuple(c for c in PACK if c not in prefix)
            start = Hand.from_deck(TABLE, hand_id="arena", deck=deck)
            require((start.observe(0).hole_cards, start.observe(1).hole_cards) == (h0, h1),
                    "unexpected Rust dealing order")
            require(len(row["new"]) == 2 and "old" not in row, "expected one seat pair")
            for seat in range(2):
                play(start, row["new"][seat], seat, board, sample, fixture, counts, menu)
            counts["deals"] += 1
            counts["sampled_deals"] += int(sample)
        except Exception as exc:
            raise ValueError(f"deal {index}, seat {seat}: {exc}") from exc
    return counts


def batches(lines, header, args):
    offset, num = header["offset"], header["deals"]
    batch = []
    with subprocess.Popen([ROOT / "build/cfr_deals", header["seed"], str(offset), str(num)],
                          stdout=subprocess.PIPE, text=True) as deals:
        for i in range(offset, offset + num):
            sample = (i - offset) % args.sample_every == 0
            batch.append((i, next(lines), deals.stdout.readline(), sample, args.fixture, args.menu))
            if len(batch) == 256:
                yield batch
                batch = []
        require(not deals.stdout.readline() and deals.wait() == 0, "deal export failed")
    if batch:
        yield batch


def run(args):
    path = args.log / "cfr.jsonl" if args.log.is_dir() else args.log
    rust = Path(getattr(pokers, "pokers", pokers).__file__)
    require(any(rust.name.endswith(suffix) for suffix in EXTENSION_SUFFIXES),
            "expected a compiled pokers extension")
    digest = sha256()
    counts = Counter()
    with path.open("rb") as data:
        def records():
            for raw in data:
                digest.update(raw)
                yield raw
        lines = records()
        h = json.loads(next(lines))
        require(h["rules"] == "HU100-50-100-0-0-v1" and not h["old"], "unknown rules or cohort")
        require(h["opponent"] == ("cfr-fixture" if args.fixture else "cfr-menu" if args.menu else "cfr"),
                "wrong opponent")
        require(h.get("menu_projection") == ("cfr-v2-linear-v1" if args.menu else None), "wrong menu")
        expected = None if args.fixture else RELEASES[TAG]["model"]["sha256"]
        require(h["opponent_release"] == TAG and h["opponent_sha256"] == expected, "wrong identity")
        require(type(h["deals"]) is int and 1 <= h["deals"] <= 100000000 and
                type(h["offset"]) is int and 0 <= h["offset"] <= 2000000000, "bad range")
        work = batches(lines, h, args)
        if args.workers == 1:
            for result in map(replay_batch, work):
                counts.update(result)
        else:
            with ProcessPoolExecutor(args.workers) as pool:
                for result in pool.map(replay_batch, work):
                    counts.update(result)
        footer = json.loads(next(lines))
        require(next(lines, None) is None, "trailing data")
    require(all(footer[k] == v for k, v in h.items()), "footer differs from header")
    require(counts["deals"] == h["deals"] and counts["hands"] == 2 * h["deals"], "missing hands")
    require(counts["hero_actions"] == footer["new_stats"]["decisions"], "wrong hero count")
    external = {k: counts[k] for k in ("exact", "translated", "uniform", "synthetic_menu", "fallback")}
    require(Counter(footer["external_actions"]) == Counter(external), "wrong external counts")
    bb100 = counts["net_chips"] / counts["hands"]  # 100 chips/BB
    require(footer["bb100"] == bb100, "bb100 disagrees with Rust payout")
    report = path.with_name("report.json")
    if path.name == "cfr.jsonl" and report.exists():
        require(json.loads(report.read_bytes())["log_sha256"] == digest.hexdigest(), "wrong log digest")
    observations = sum(counts["sampled_" + street] for street in STREETS)
    return dict(verified=True, fixture_only=args.fixture, shared_menu=args.menu, log_sha256=digest.hexdigest(),
                upstream=COMMIT, opponent_release=TAG, opponent_sha256=expected,
                engine="src.game.hand.Hand + pokers", seed=h["seed"], offset=h["offset"],
                pokers_sha256=file_hash(rust), deals_binary_sha256=file_hash(ROOT / "build/cfr_deals"),
                sample_every=args.sample_every, sampled_observations=observations,
                bb100=bb100, **counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path, help="arena JSONL file or merged match directory")
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--sample-every", type=int, default=100, help="compare views every Nth deal")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--fixture", action="store_true", help="only accept synthetic cfr-fixture logs")
    modes.add_argument("--menu", action="store_true", help="verify both players against upstream v2")
    args = parser.parse_args()
    if args.workers < 1 or args.sample_every < 1:
        parser.error("workers and sample-every must be positive")
    print(json.dumps(run(args), indent=2, sort_keys=True))
