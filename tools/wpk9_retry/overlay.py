"""Build a strictly separate retry variant while keeping the tested engines byte-identical."""
from hashlib import sha256
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'build/wpk2_retry_headers'
# The two frozen searches share a sampler. One call attempts at most 128 full deals.
# All of its state on rejection lives in draws and r. Never keep a partial deal.
SITES = {
    'wpk9_v2/resolve.hpp': (
        '3360b20dda9cf331216c18419d8f5c23b229deecc1c6bb0eef74df789c7f04e2',
        's.actor,h,b,deck,ranges,draws,r', 'abort'),
    'wpk9_field/search.hpp': (
        '3b7ac0da70d68ea98c0b90ce8a710d1e5fa9a2f97baf8b4f981119cf934c7122',
        's.actor,hole,board,deck,ranges,draws,r', 'stop')
}


def generate(key):
    digest, args, abort = SITES[key]
    raw = (ROOT / 'include' / key).read_bytes()
    if sha256(raw).hexdigest() != digest:
        raise ValueError(f'Unexpected frozen source {key}')
    source = raw.decode()
    before = f'if(!w.sample({args}))return {abort}();'
    if source.count(before) != 1:
        raise ValueError(f'Missing call in {key}')
    # The original draw stream continues, including after a block of 128 collisions.
    # Shared deadline and a hard ceiling of 4096 proposals per accepted simulation.
    after = (f'for(int batch=1;!w.sample({args});++batch)'
             f'if(batch>=32||timer.expired())return {abort}();')
    result = source.replace(before, after)
    dest = OUT / key
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(result)


if __name__ == '__main__':
    if len(sys.argv) != 2 or sys.argv[1] not in SITES:
        raise SystemExit('expected frozen relative include path')
    generate(sys.argv[1])
