#!/usr/bin/env python3
"""Offline JSONL opponent using the pinned HU100 v0.5.3 public policy."""
import argparse
from contextlib import redirect_stdout
import json
import math
import re
import sys

from cfr_download import ASSETS, BUNDLE, SOURCE_DIR, TAG, check, verify_source


def cards(text, sizes):
    if not isinstance(text, str) or len(text) not in sizes or not re.fullmatch(
            r"(?:[2-9TJQKA][cdhs])*", text):
        raise ValueError("expected rank/suit cards such as AcJd")
    return tuple(text[i:i+2] for i in range(0, len(text), 2))


def observation(request):
    # The upstream public translator already implements native HU betting.
    # Feed its actual events to the upstream observer. No hidden deal or random
    # seed is constructed, and no approximation is applied to the real bets.
    from src.blueprint.action_translation import Betting
    from src.game.observation import (
        ActionTaken, BlindPosted, BoardDealt, Decision, HandStarted, replay,
    )
    from src.game.types import Action, ActionKind, Street

    if not isinstance(request, dict) or set(request) != {"button", "hand", "board", "actions"}:
        raise ValueError("supply exactly button, hand, board and actions")
    button, actions = request["button"], request["actions"]
    if type(button) is not int or button not in (0, 1):
        raise ValueError("button must be 0 or 1")
    if not isinstance(actions, list) or len(actions) > 256:
        raise ValueError("expected an array of actions")
    hand = cards(request["hand"], (4,))
    board = cards(request["board"], (0, 6, 8, 10))
    if len(set(hand + board)) != len(hand + board):
        raise ValueError("duplicate visible card")
    stacks = (10000, 10000)
    events = [HandStarted("arena", ("p0", "p1"), stacks, button, 50, 100, "0.01")]
    state = Betting(stacks, actor=button)
    for seat, amount in ((button, 50), (1-button, 100)):
        blind = BlindPosted(seat, amount)
        state = state.blind(blind)
        events.append(blind)
    streets = {0: (Street.FLOP, 3), 3: (Street.TURN, 4), 4: (Street.RIVER, 5)}
    dealt = 0
    for token in actions:
        if token == "x":
            action = Action(ActionKind.CHECK)
        elif token == "c":
            action = Action(ActionKind.CALL)
        elif isinstance(token, str) and re.fullmatch(r"r[1-9][0-9]{0,4}", token):
            action = Action(ActionKind.RAISE, int(token[1:]))
        else:
            raise ValueError("invalid or terminal action")
        events.append(Decision(state.actor, state.legal()))
        previous = state
        state, paid = state.apply(action)
        events.append(ActionTaken(previous.actor, previous.street, action, paid))
        if state.actor is None:
            if not all(state.stacks) or dealt == 5:
                raise ValueError("hand already complete")
            street, end = streets[dealt]
            if len(board) < end:
                raise ValueError("missing public cards")
            deal = BoardDealt(street, board[dealt:end])
            events.append(deal)
            state = state.board(deal, button, 100)
            if state is None:
                raise ValueError("invalid betting boundary")
            dealt = end
    if len(board) != dealt:
        raise ValueError("future cards supplied")
    events.append(Decision(state.actor, state.legal()))
    return replay(tuple(events), state.actor, hand)


def native_menu(view):
    from src.blueprint.abstraction import HU100_EQUITY_MENU_V2_SCHEMA, schema_choices
    return schema_choices(view, HU100_EQUITY_MENU_V2_SCHEMA)


def token(action):
    if action.raise_to is not None:
        return "r" + str(action.raise_to)
    return {"fold": "f", "check": "x", "call": "c"}[action.kind.value]


def response(view, decision):
    menu, probabilities, _, info = decision
    if tuple(menu) != native_menu(view) or len(probabilities) != len(menu):
        raise ValueError("unexpected native menu or probability shape")
    mode = info["mode"]
    if mode not in {"exact", "translated", "uniform"}:
        raise ValueError("unrecognized lookup mode")
    values = [float(p) for p in probabilities]
    if (any(not math.isfinite(p) or p < 0 for p in values)
            or abs(math.fsum(values) - 1) > 1e-8):
        raise ValueError("invalid policy probabilities")
    return {
        "policy": [[token(item.action), p] for item, p in zip(menu, values)],
        "mode": mode,
        "fallback": mode == "uniform",
        "reason": info["reason"],
        "bound_reached": bool(info.get("bound_reached")),
        "translation_states": int(info.get("states", 0)),
    }


def load(test):
    verify_source()
    if not test:
        # Avoid an expensive initialization or opaque dependency error when a
        # transfer has not finished. load_policy verifies the whole bundle.
        missing = [name for name, (size, _) in ASSETS.items()
                   if not (BUNDLE / name).is_file() or (BUNDLE / name).stat().st_size != size]
        if missing:
            raise ValueError(f"incomplete CFR {TAG} bundle ({len(missing)} assets missing or short), "
                             "run python3 tools/cfr_download.py")
        for name in ("SHA256SUMS", "release-manifest.json"):
            if not check(BUNDLE / name, ASSETS[name][1]):
                raise ValueError(f"untrusted {name}")
    if sys.version_info < (3, 11):
        raise RuntimeError("use Python 3.11 with upstream requirements-play.txt")
    sys.path.insert(0, str(SOURCE_DIR))
    if test:
        return None
    from src.policies.hu100_release import load_policy
    from src.play_api.configuration import policy_table
    from cfr_cache import load_release
    version, policy = load_release(load_policy)
    if version != TAG:
        raise ValueError("wrong CFR release")
    policy_table(policy)  # validates the table, K50 and translation identities
    return policy


def evaluate(policy, request, *, test=False):
    if request == {"op": "identity"}:
        if test:
            return {"fixture_only": True, "release": TAG, "weights_sha256": None}
        # Read the digest from the loaded policy, then check the tag's pin.
        from src.policies.hu100_bundle import RELEASES
        digest = policy.description["weights_sha256"]
        if digest != RELEASES[TAG]["model"]["sha256"]:
            raise ValueError("CFR policy identity mismatch")
        return {"fixture_only": False, "release": TAG, "weights_sha256": digest}
    view = observation(request)
    if test:
        menu = native_menu(view)
        result = response(view, (menu, [1 / len(menu)] * len(menu), False,
                                 {"mode": "uniform", "reason": "synthetic-test-only"}))
        return dict(result, fixture_only=True, mode="synthetic_menu")
    return response(view, policy.distribution_with_telemetry(view))


def self_test():
    # Exercise real public state and v2 menus using synthetic probabilities.
    def require(ok):
        if not ok:
            raise AssertionError("CFR bridge self-test failed")

    def case(button=0, board="", actions=()):
        return dict(button=button, hand="AcJd", board=board, actions=list(actions))

    require(evaluate(None, {"op": "identity"}, test=True) ==
            {"fixture_only": True, "release": TAG, "weights_sha256": None})
    for button in (0, 1):
        start = observation(case(button))
        require(start.seat == button and start.pot == 150)
        require([token(c.action) for c in native_menu(start)] ==
                ["f", "c", "r200", "r300", "r400", "r500"])
        limp = observation(case(button, "", ["c"]))
        require(limp.actor == 1 - button and token(native_menu(limp)[0].action) == "x")
        flop = observation(case(button, "As7d3c", ["r250", "c", "r415"]))
        require(flop.pot == 915 and flop.actor == button and flop.legal_actions.min_raise_to == 830)
        turn = observation(case(button, "As7d3cTs", ["r250", "c", "r415", "c"]))
        require(turn.pot == 1330 and turn.actor == 1 - button)
        river = observation(case(button, "As7d3cTs2d", ["c", "x", "x", "x", "x", "x", "x"]))
        require(river.actor == button and river.pot == 200)
        short = observation(case(button, "", ["r9800"]))
        require([token(c.action) for c in native_menu(short)] == ["f", "c", "r10000"])
        jam = observation(case(button, "", ["r9800", "r10000"]))
        require([token(c.action) for c in native_menu(jam)] == ["f", "c"])
        for mode in ("exact", "translated", "uniform"):
            menu = native_menu(flop)
            decision = menu, [1/len(menu)] * len(menu), False, {"mode": mode, "reason": "test"}
            require(response(flop, decision)["fallback"] == (mode == "uniform"))
    for request in (case(2), case(0, "", ["r199"]), case(0, "Ac7d3c", ["c", "x"]),
                    case(0, "", ["r250", "c"]), case(0, "Ad7d3c"),
                    case(0, "", ["r10000", "c"]), case(0, "", ["f"])):
        try:
            observation(request)
        except ValueError:
            continue
        raise AssertionError(f"accepted invalid request: {request}")
    print("PASS public replay, native v2 menu, fallback flags. Synthetic probabilities only.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--self-test", action="store_true", help="test real public menus without weights")
    modes.add_argument("--test-menu", action="store_true", help="synthetic JSONL transport test only")
    args = parser.parse_args()
    if args.self_test:
        load(True)
        self_test()
        return
    try:
        with redirect_stdout(sys.stderr):
            policy = load(args.test_menu)
        startup_error = None
    except Exception as exc:
        startup_error = f"CFR startup failed: {exc}"
        print(startup_error, file=sys.stderr)
    for line in sys.stdin:
        try:
            if startup_error:
                raise RuntimeError(startup_error)
            with redirect_stdout(sys.stderr):
                result = evaluate(policy, json.loads(line), test=args.test_menu)
            print(json.dumps(result, allow_nan=False), flush=True)
        except Exception as exc:
            print(json.dumps({"error": str(exc)}), flush=True)


if __name__ == "__main__":
    main()
