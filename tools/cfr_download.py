#!/usr/bin/env python3
"""Resume downloads and verify the official CFR-NLHE-6max HU100 v0.5.3 release."""
import argparse
from hashlib import sha256
from http.client import HTTPException
from pathlib import Path
import re
import shutil
import sys
import time
from urllib.request import Request, urlopen

LOCAL = Path(__file__).resolve().parents[1] / ".local"
SOURCE_DIR = LOCAL / "cfr-src"
BUNDLE = LOCAL / "cfr"
REPO = "dberweger2017/CFR-NLHE-6max"
COMMIT = "74f1be71c1b0f4851dac5e701862e22a1290da23"
TAG = "v0.5.3"
RAW = f"https://raw.githubusercontent.com/{REPO}/{COMMIT}/"
RELEASE = f"https://github.com/{REPO}/releases/download/{TAG}/"

# Pinned from the tagged Git tree (only the inference dependency closure)
# and the GitHub release asset metadata. Never trust a downloaded checksum list
# without a separately fixed digest.
SOURCE = {
    "LICENSE.txt": "5fc9f2aa612eabcf1fa99982c0e18586d07afe8ae847ee2b2f077f3b3892f189",
    "requirements-play.txt": "bfda42df31dc85f761d21929dc21f9fe64cbecddc651884fd202291d9f10cea9",
    "src/__init__.py": "e9a73170643247aa27df6a3933d607922ca86f92ff0573c4ca49129dfac70d2f",
    "src/blueprint/__init__.py": "0ebb454e7dcc55c217e9173af13dd4372f429a88aa85b03839748d904824c1d5",
    "src/blueprint/abstraction.py": "c437b35982a4ce8a475951a82f341d39fd44135a035aa9d6976081172e5ae3dd",
    "src/blueprint/action_translation.py": "4e1be97b21f08f05874ca929b5676ef4552fee95363c02582ce78ac0d446cbce",
    "src/blueprint/artifact.py": "cfa2bb271e1142934c4930d4e179e82229b7e27955d83fef5641e1c1bfecbfaa",
    "src/blueprint/average.py": "6e93bf931de30d6cea4377795408b093a6f8acab4a85e99ffaf26eb1378af3c0",
    "src/blueprint/cards_v2.py": "190d530ce66d65a031334d95600ce0f005d81324a7353170dcebf1d64a6ccd92",
    "src/blueprint/compact_policy.py": "c1f3f54497ea5918e8cb382fc7c984957e17fc6977afdad796e9077af3409213",
    "src/blueprint/equity_buckets.py": "4263182bff36f588847a2287a02f69e902a817ba31f9f1e4ae980b2cbe298b25",
    "src/blueprint/policy_cache.py": "8184ad41b77e9b6ee2118b3e225c46379cbc1902972a17cae856181a3e49d7f7",
    "src/blueprint/solver.py": "424a61e2ea0e5ee7d946f277cd2d676990ffca6ff982f93d2fcf0e3eb68b0190",
    "src/game/__init__.py": "29fa6703a35d99b8d1be9950788cf7c8dff7b91b8a70362fd275e31762654347",
    "src/game/hand.py": "36b8fd10f10fae12fe17823403ee4c79224ae434d9c443b29350625e31d23eda",
    "src/game/observation.py": "75e93078fe57403630d1a8c6129e8943732291e5fd4f2c0328eeec185d5c1fbb",
    "src/game/showdown.py": "17b01088c5b062b77bd3df687b99d0892ef94fe90299d25d25b81fb5597cc10f",
    "src/game/types.py": "e878a623d10f415ddef6411075bf21e392782abf3b1d867efaab3746ea6264a9",
    "src/play_api/__init__.py": "0e3e9df4c3ccf119d70a457db6181d0fb24bbc9140b122819c31de638e7cd0f9",
    "src/play_api/configuration.py": "17aa12ec27dab4b6122cc255ecd69b20aea179ff1be204c141f38af956d03b61",
    "src/policies/__init__.py": "091026cb40305d2646f5c927d2129cf1c360bf0e2704146e6ad547e5bf497436",
    "src/policies/files.py": "b6f8612a0e62211f2dad600f75da03fbd423c715f3fe275f06c86359005990e4",
    "src/policies/hu100_bundle.py": "e43e44e1a6fe1264ddfd74646eaf0ff4a31e94d318fe70ce62086dd4851717d7",
    "src/policies/hu100_release.py": "e2ae3d08dfa0619d6b27de8a031963666c37cfe9fd3271bc700c548d67100145",
    "src/policies/hu100_research.py": "ed6b625438d4b2d1e61fdbadfc038357d88d8f614e8ce4c84b47bf84cdcf5529",
}
ASSETS = {
    "flop-k50.bin":
        (12867944, "084e243ded9fe93ad03cd59601f22f16c3210592f51e1e3646a60983b572c111"),
    "INSTALL.md":
        (2570, "697e5d77578a33eea8b32ecff33aedaaa29173ca694a7e347b0b7e7a5025b5b8"),
    "MODEL_CARD.md":
        (4420, "a63ea023144a552aa1ba4ea439c2fd9d1beaea9d72e0952a022d4243079807f7"),
    "O5B-HU100-K50-menu-v2-frozen-average-seed-2026100601.jsonl.gz.part-001":
        (1073741824, "3a0a95117efe3fafc1c99a93563683de57f976ec776ee0b755daf682af5a66c7"),
    "O5B-HU100-K50-menu-v2-frozen-average-seed-2026100601.jsonl.gz.part-002":
        (1073741824, "9ef0c480cc7ffea65a22c01d986b4ad6522060445d855a5e73734fcec3160592"),
    "O5B-HU100-K50-menu-v2-frozen-average-seed-2026100601.jsonl.gz.part-003":
        (1048807903, "f4171fa4309ada3df445cf0f70ff333296f4be4ff285eec88c1f51e49089f0e6"),
    "release-manifest.json":
        (3676, "86a6cd999db08b1af5ccf1551b12db4b4fb7e80f1ab23917c3b397c940b707db"),
    "RELEASE_NOTES.md":
        (2757, "f4337ffa4daa3d7cf17142a89502a87cc3c3990710bae5df0a086d6615c30c33"),
    "river-k50.bin":
        (1231562564, "70c1cb5ecf4cd292e4c89dc2200f7c8381100be3b0288ceeb0a12a3e83977629"),
    "SHA256SUMS":
        (1066, "7600feb9be20b9f67ce5a72be619aeaf7d55ebab0b68f0553384cf341198df12"),
    "turn-k50.bin":
        (139600524, "c0bc6a8aa0535553118109d18a32d3b4dc6880e937c263cdc87472b1ae9f168f"),
    "verify_hu100_bundle.py":
        (19347, "e43e44e1a6fe1264ddfd74646eaf0ff4a31e94d318fe70ce62086dd4851717d7"),
}


def digest(path):
    sha = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            sha.update(chunk)
    return sha.hexdigest()


def check(path, expected, size=None):
    return (not path.is_symlink() and path.is_file()
            and (size is None or path.stat().st_size == size)
            and digest(path) == expected)


def verify_source():
    for name, expected in SOURCE.items():
        if not check(SOURCE_DIR / name, expected):
            raise ValueError(f"missing or unverified source {name}, run tools/cfr_download.py --source-only")


def receive(url, partial, size):
    start = partial.stat().st_size if partial.exists() else 0
    headers = {"Accept-Encoding": "identity"}
    if start:
        headers["Range"] = f"bytes={start}-"
    with urlopen(Request(url, headers=headers), timeout=90) as reply:
        if reply.status == 206:
            match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", reply.headers.get("Content-Range", ""))
            if not match or int(match[1]) != start or (size and int(match[3]) != size):
                raise ValueError(f"inconsistent Content-Range for {url}")
            mode = "ab"
        elif reply.status == 200:
            # Some proxies strip Range. A full 200 must never be appended.
            mode = "wb"
        else:
            raise OSError(f"unexpected HTTP response {reply.status}")
        with partial.open(mode) as output:
            for chunk in iter(lambda: reply.read(1 << 20), b""):
                output.write(chunk)
                if size and output.tell() > size:
                    raise ValueError(f"oversized response for {url}")


def download(url, path, expected, size=None):
    if check(path, expected, size):
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(path.name + ".partial")
    if path.is_symlink() or partial.is_symlink():
        raise ValueError(f"refusing symlink for {path}")
    # Resume an interrupted manual download without altering the original
    # until a complete, verified replacement is ready.
    if size and path.is_file() and path.stat().st_size < size and not partial.exists():
        shutil.copyfile(path, partial)
    for attempt in range(4):
        start = partial.stat().st_size if partial.exists() else 0
        print(f"{path.name} {start}/{size or '?'}", file=sys.stderr, flush=True)
        try:
            if not size or start < size:
                receive(url, partial, size)
            if size and partial.stat().st_size < size:
                raise OSError(f"short transfer for {path.name}")
            if not check(partial, expected, size):
                # A complete but corrupt download must never be used for play.
                partial.unlink()
                if start and path.is_file() and path.stat().st_size == start:
                    # Keep an invalid manual prefix out of future retries
                    # without modifying the original unverified file.
                    partial.touch()
                raise ValueError(f"SHA-256 mismatch for {path.name}")
            partial.replace(path)
            return
        except (OSError, HTTPException):
            if attempt == 3:
                raise
            time.sleep(2**attempt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--source-only", action="store_true", help="fetch only Python sources for the bridge")
    mode.add_argument("--verify", action="store_true", help="offline source and published asset verification")
    mode.add_argument("--asset", choices=sorted(ASSETS), help="download or resume just one published asset")
    args = parser.parse_args()
    if not args.source_only and not args.asset and sys.version_info < (3, 11):
        parser.error("the official release verifier requires Python 3.11+")
    if not args.verify and not args.asset:
        for name, expected in SOURCE.items():
            download(RAW + name, SOURCE_DIR / name, expected)
    if not args.asset:
        verify_source()
    if args.source_only:
        print(f"Verified {len(SOURCE)} source files at {COMMIT}")
        return
    if not args.verify:
        targets = [args.asset] if args.asset else sorted(ASSETS, key=lambda n: ASSETS[n][0])
        for name in targets:
            size, expected = ASSETS[name]
            download(RELEASE + name, BUNDLE / name, expected, size)
    if args.asset:
        print(f"Verified {args.asset}")
        return
    for name, (size, expected) in ASSETS.items():
        if not check(BUNDLE / name, expected, size):
            raise ValueError(f"missing or damaged asset {name}")
    sys.path.insert(0, str(SOURCE_DIR))
    from src.policies.hu100_bundle import verify_bundle
    verify_bundle(BUNDLE, expected_source=COMMIT, require_publication=True)
    print(f"Verified all {len(ASSETS)} assets and reassembled stream against {TAG}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, HTTPException) as error:
        sys.exit(f"CFR download or validation failed: {error}")
