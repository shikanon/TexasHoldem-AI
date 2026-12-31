"""Project public action data alongside the canonical PHH continuity masks.

Use the existing sample runner unchanged, then join its ordered outcomes
to the card-free numeric action streams. The second local read avoids a
second implementation of the pseudonym/seat/time continuity rule.
Source: Juho Kim, PHH HandHQ, doi:10.5281/zenodo.24632964, CC BY 4.0.
"""
from argparse import Namespace
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/wpk9_public_study'))
from sample import read_new, run, require


def main():
    cache = ROOT / '.local/wpk2/SourceReview1'
    stream = StringIO()
    # run() verifies every byte range, checks overlap and runs the native
    # betting replay. The diagnostic is deliberately offline only.
    with redirect_stdout(stream):
        run(Namespace(cache=cache, binary=ROOT / 'build/wpk2_public_study', fetch=False))
    stream.seek(0)
    tables, meta = read_new(cache, False)
    require(json.loads(next(stream)) == meta == json.loads(
        (ROOT / 'reports/wpk9-public-transfer.json').read_bytes())['sample'], 'different study sample')
    for ordinal, key in enumerate(sorted(tables)):
        site, _, bb, day, _ = key
        for _, _, sb, _, public in sorted(tables[key]):
            row = next(stream).split()
            require(row[:3] == [site, str(bb), str(day)], 'unmatched lot')
            if row[3:] == ['BAD']:
                print(site, bb, day, 'BAD')
                continue
            require(len(row) == 18 and int(row[3]) == ordinal and int(row[5]) == sb, 'unmatched hand')
            # No table name, exact time, hand ID, person ID, cards or payouts.
            print(*row, public)
    require(not stream.readline(), 'unconsumed study rows')


if __name__ == '__main__':
    main()
