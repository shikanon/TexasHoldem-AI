"""Postflop sampling diagnostics on paired synthetic requests, no EV claims."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

from wepoker9_probe import ask, decision_summary


def evaluate(engine, fixtures, seeds, conditional):
    rows = []
    with subprocess.Popen([str(engine.resolve())], text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
        for seed in seeds:
            for d in fixtures:
                q = dict(d['request'], seed=seed)
                r, ms = ask(p, q, q['seat'])
                if (r['method'] != 'wpk9_research_v4' or r['action'] not in r['actions'] or
                        conditional != (r.get('continuation_proposal') == 'conditional_sis')):
                    raise ValueError('expected v0.4.0 and v0.4.1 engines, in order')
                rows.append(dict(name=d['name'], seed=seed, reply=r, ms=ms))
        p.stdin.close()
    if p.returncode:
        raise RuntimeError('failed replay')
    return dict(engine_sha256=hashlib.sha256(engine.read_bytes()).hexdigest(),
                summary=decision_summary(rows), rows=[dict(name=row['name'], seed=row['seed'], ms=row['ms'],
                **{k: v for k, v in row['reply'].items() if k.startswith('continuation_') or k in
                   ['limited', 'action', 'fallback', 'effective_visits', 'visits', 'iterations']}) for row in rows])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['reference', 'candidate', 'output']:
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    if args.output.exists():
        parser.error('use a new output file')
    source = Path(__file__).resolve().parents[1] / 'reports' / 'wepoker9-v0.4.0-probe.json'
    fixtures = [d for d in json.loads(source.read_text())['decisions'] if len(d['request']['board']) in (6, 8)]
    seeds = [29, 43, 59, 71, 83]
    old = evaluate(args.reference, fixtures, seeds, False)
    new = evaluate(args.candidate, fixtures, seeds, True)
    changed = sum(a['action'] != b['action'] for a, b in zip(old['rows'], new['rows']))
    result = dict(schema='wpk9-sampling-v4.1', fixtures=source.name, seeds=seeds, changed=changed,
                  reference=old, candidate=new, scope='Paired synthetic flop/turn diagnostics only. No profit test.')
    with args.output.open('x') as f:
        json.dump(result, f, allow_nan=False, indent=2)
        f.write('\n')
    print('action changes', changed)
    for x in old, new:
        print(x['summary'])


if __name__ == '__main__':
    main()
