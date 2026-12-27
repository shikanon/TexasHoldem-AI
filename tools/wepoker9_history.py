"""Rebuild isolated WPK9 historical C++ engines and compare public contracts."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = 'wpk9-history-v1'
VERSIONS = {
    'v0.2.0': ('025bef00d16dece31a941e1ba094c90148e7f6a5', 'rollout'),
    'v0.3.0': ('5e0e32c5eed9668bbb88f3669c51c57611ff661c', 'multiway'),
}
JSON_HEADER = '.local/include/nlohmann/json.hpp'
JSON_SHA = 'aaf127c04cb31c406e5b04a63f1ae89369fccde6d8fa7cdda1ed4f32dfc5de63'
V3_PROBE = 'reports/wepoker9-v0.3.0-probe.json'
CPP = ['tools/wepoker9.cpp', 'src/multi_search.cpp', 'src/common.cpp',
       'src/multi_settlement.cpp', 'src/multi_betting.cpp', 'src/game.cpp']
HEADERS = ['include/hu/game.hpp', 'include/hu/decision.hpp', 'include/hu/policy.hpp',
           'include/multi/betting.hpp', 'include/multi/pots.hpp', 'include/multi/search.hpp',
           'include/multi/settlement.hpp', 'include/multi/threshold.hpp']
V3_EXTRA = ['include/multi/equity.hpp', 'include/multi/preflop_prior.hpp', 'include/multi/texture.hpp']


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def digest(b):
    return hashlib.sha256(b).hexdigest()


def signature(value):
    return digest(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode())


def write_new(path, data):
    with Path(path).open('x') as out:
        json.dump(data, out, indent=2, allow_nan=False)
        out.write('\n')


def blob(commit, path):
    return subprocess.check_output(['git', '--no-replace-objects', 'cat-file', 'blob',
                                    f'{commit}:{path}'], cwd=ROOT)


def snapshot(tag):
    files = CPP + HEADERS + (V3_EXTRA if tag == 'v0.3.0' else [])
    return {f: blob(VERSIONS[tag][0], f) for f in files}


def freeze(out):
    """Only a complete, new directory receives a manifest. Never touch either checkout."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=False)
    header = (ROOT / JSON_HEADER).read_bytes()
    require(digest(header) == JSON_SHA, 'check nlohmann/json.hpp against tools/setup_json.sh')
    target = '-mcpu=native' if platform.machine() in ('arm64', 'aarch64') else '-march=native'
    cmd = ['clang++', '-std=c++20', '-O3', target, '-Iinclude', '-isystem', '.local/include',
           *CPP, '-o', 'wepoker9']
    data = dict(schema=SCHEMA, compiler=subprocess.check_output(['clang++', '--version'], text=True),
                platform=platform.platform(), command=cmd, engines={})
    for tag, (commit, continuation) in VERSIONS.items():
        directory = out / tag
        directory.mkdir()
        sources = snapshot(tag)
        sources[JSON_HEADER] = header
        for path, content in sources.items():
            file = directory / path
            file.parent.mkdir(parents=True, exist_ok=True)
            with file.open('xb') as f:
                f.write(content)
            file.chmod(0o444)
        subprocess.run(cmd, cwd=directory, check=True)
        binary = directory / 'wepoker9'
        binary.chmod(0o555)
        files = {f: digest(content) for f, content in sources.items()}
        data['engines'][tag] = dict(binary=f'{tag}/wepoker9', sha256=digest(binary.read_bytes()),
                                    commit=commit, continuation=continuation,
                                    sources_sha256=signature(files), files=files)
    write_new(out/'manifest.json', data)
    return data


def load_manifest(manifest):
    path = Path(manifest)
    data = json.loads(path.read_text())
    require(data['schema'] == SCHEMA and set(data['engines']) == set(VERSIONS), 'wrong history schema')
    for tag, (commit, continuation) in VERSIONS.items():
        item = data['engines'][tag]
        require(item['commit'] == commit and item['continuation'] == continuation and
                item['binary'] == f'{tag}/wepoker9', f'{tag}: history identity mismatch')
        binary = path.parent / item['binary']
        require(not binary.is_symlink() and not binary.parent.is_symlink() and
                binary.is_file() and os.access(binary, os.X_OK) and
                digest(binary.read_bytes()) == item['sha256'], f'{tag}: binary mismatch')
        files = {f: digest(b) for f, b in snapshot(tag).items()}
        files[JSON_HEADER] = JSON_SHA
        require(files == item['files'] and signature(files) == item['sources_sha256'],
                f'{tag}: source manifest mismatch')
        for f, sha in files.items():
            require(digest((binary.parent/f).read_bytes()) == sha, f'{tag}: changed source {f}')
    return data


def fee(mode, gross, flop=True):
    if mode == 'fixed100':
        return 100 if gross >= 100 else 0
    return min(18, (3 * gross)//100) if flop or mode == 'every_hand' else 0


def ledger(req, paid, layers, refund=0):
    """Independent integer oracle for known winners and at most two pots."""
    gross = sum(paid)
    rake = fee(req['mode'], gross, bool(req['board']))
    if len(layers) == 1:
        fees = [rake]
    else:
        main = layers[0][0]
        # Two proportional layers. Half a chip goes to the main pot.
        first = min(rake, main) if req['allocation'] == 'main_first' else (2*main*rake+gross)//(2*gross)
        fees = [first, rake-first]
    won = [0]*9
    pots = []
    for (size, eligible, winners), charge in zip(layers, fees):
        awards = [0]*9
        for i, seat in enumerate(winners):  # ascending from button 8
            awards[seat] = (size-charge)//len(winners) + (i < (size-charge) % len(winners))
            won[seat] += awards[seat]
        pots.append(dict(gross=size, eligible=eligible, winners=winners, fee=charge, awards=awards))
    net = [w-c for w, c in zip(won, paid)]
    return dict(fee=rake, pot=gross, paid=paid, returned=[0]*8+[refund], won=won, net=net, pots=pots,
                live=layers[0][1], saw_flop=bool(req['board']), street=3 if req['board'] else 0,
                next_stack=[s+x for s, x in zip(req['stack'], net)])


def contracts(ante, room):
    # Called pots of both parities are obtained by changing which blind folds.
    folds = [[i, 'f'] for i in range(2, 8)]
    walk = dict(room, op='settle', board='', actions=folds+[[8,'r18'],[0,'f'],[1,'f']], show=[None]*9)
    paid = [ante+3,ante+6]+[ante]*6+[ante+6]
    yield 'refund', walk, ledger(walk, paid, [(sum(paid),[8],[8])], refund=12)
    for pot in (99, 100, 101, 661):
        hero = 0 if (pot-9*ante)%2 == 0 else 1
        size = (pot-9*ante-24-(3 if hero else 6))//2
        stack = [600]*8+[ante+12+size]
        blinds = [[0,'f'],[1,'c']] if hero else [[0,'c'],[1,'f']]
        pre = folds+[[8,'r12']]+blinds
        prefix = pre+[[hero,'x'],[8,'x']]*2+[[hero,'x'],[8,'r'+str(size)]]
        q = dict(room, stack=stack, op='decide', actions=prefix, board='AcAd2s5h9c',
                 hole='AsAh', seat=hero, seed=17)
        delta = pot-fee(room['mode'],pot)-size
        yield 'last_call_'+str(pot), q, dict(actor=hero, call=size, pot=pot-size,
            raise_to=None, action='c' if delta>0 else 'f', call_minus_fold=delta)
        paid = [ante+3,ante+6]+[ante]*7
        paid[hero] = paid[8] = ante+12+size
        show = [None]*9
        show[hero], show[8] = 'AsAh', 'KdKc'
        terminal = dict(room, stack=stack, op='settle', actions=prefix+[[hero,'c']], board=q['board'], show=show)
        yield 'settle_'+str(pot), terminal, ledger(terminal, paid, [(pot,[hero,8],[hero])])
        if pot == 101:
            tie = dict(terminal, board='TsJsQsKsAs', show=['AcAh' if i==hero else v for i,v in enumerate(show)])
            yield 'split', tie, ledger(tie, paid, [(pot,[hero,8],[hero,8])])
    # UTG all in preflop takes the main pot. BB beats BTN in the side pot.
    for method in ('proportional','main_first'):
        prefix = [[2,'r12']]+folds[1:]+[[8,'c'],[0,'f'],[1,'c']]+[[1,'x'],[8,'x']]*2
        req = dict(room, op='settle', stack=[600,600,ante+12]+[600]*6,
                   actions=prefix+[[1,'x'],[8,'r33'],[1,'c']], board='As4d6h7s2d',
                   allocation=method, show=[None,'KdKc','AhAd']+[None]*5+['QcQh'])
        paid = [ante+3,ante+45,ante+12]+[ante]*5+[ante+45]
        yield 'side_'+method, req, ledger(req, paid, [(9*ante+39,[1,2,8],[2]),(66,[1,8],[1])])


def cases(iterations=24, recorded=False):
    probe = json.loads(blob(VERSIONS['v0.3.0'][0], V3_PROBE))
    for ante in (3,6):
        for mode in ('flop_only','every_hand','fixed100'):
            room = dict(profile='wpk9-each-1sb' if ante==3 else 'wpk9-each-1bb', mode=mode,
                        button=8, sb=3, bb=6, stack=[600]*9, rounding='floor', allocation='proportional')
            group = ('ABA/' if ante==3 else 'ABB/') + mode + '/'
            for item in probe['decisions']:
                req, old = item['request'], item['reply']
                exact = recorded and ante==3 and mode==req['mode']
                q = dict(req, **room)
                del q['continuation']
                if not exact:
                    q.update(iterations=iterations, budget_ms=1800)
                # No historical bet goes all in. Extra antes affect pot and
                # remaining stack, never the call price or reopening threshold.
                expected = dict(actor=q['seat'], call=old['call'], pot=old['pot']+9*(ante-3),
                                raise_to=[old['raise_to'][0], old['raise_to'][1]-(ante-3)])
                if exact:
                    expected['archived_action'] = old['action']
                yield group+item['name'], q, expected
            for name, q, expected in contracts(ante, room):
                if q['op']=='decide':
                    q.update(iterations=iterations, budget_ms=1800)
                yield group+name, q, expected


def legal(token, expected):
    if not isinstance(token, str):
        return False
    if token in ('f','c','x'):
        return token in (('f','c') if expected['call'] else ('x',))
    limits = expected['raise_to']
    return bool(limits and re.fullmatch(r'r[1-9][0-9]{0,9}', token) and
                limits[0] <= int(token[1:]) <= limits[1])


def inspect(q, r, expected, tag):
    if not isinstance(r,dict) or 'error' in r:
        return ['engine_error']
    errors = []
    for k,v in expected.items():
        if k=='archived_action':
            if tag=='v0.3.0' and r.get('action')!=v:
                errors.append('recorded_action')
        elif k=='call_minus_fold':
            if type(r.get(k)) not in (int,float) or not math.isclose(r[k],v,abs_tol=1e-8):
                errors.append(k)
        elif k!='raise_to' or v is not None:
            if r.get(k)!=v:
                errors.append(k)
        elif k in r:
            errors.append(k)
    if q['op']=='settle':
        actions = r.get('actions')
        if not isinstance(actions,list) or any(not isinstance(e,dict) for e in actions) or [
                [e.get('seat'),e.get('action')] for e in actions] != q['actions']:
            errors.append('timeline')
        return errors
    menu = r.get('actions')
    if not isinstance(menu,list) or not menu or not all(legal(a,expected) for a in menu) or len(set(menu))!=len(menu):
        errors.append('menu')
    elif r.get('action') not in menu:
        errors.append('illegal_action')
    elif 'prob' in r:
        p = r['prob']
        if (not isinstance(p,list) or len(p)!=len(menu) or
            any(type(x) not in (int,float) or not 0<=x<=1 for x in p) or
            not math.isclose(sum(p),1.) or p[menu.index(r['action'])]<=0):
            errors.append('policy')
    if r.get('fallback')=='insufficient_budget':
        errors.append('insufficient_budget')
    return errors


def evaluate(binary, tag, continuation, samples):
    # Independent process and hard watchdog per request. Compare decisions
    # only, never label subprocess launch time as engine solve time.
    rows = {}
    for name,req,expected in samples:
        q = dict(req)
        if q['op']=='decide':
            q['continuation'] = continuation
        try:
            payload = subprocess.check_output([str(binary)], input=json.dumps(q)+'\n',
                                              text=True, timeout=3)
            reply = json.loads(payload)
        except (subprocess.SubprocessError, OSError, ValueError):
            rows[name] = dict(errors=['timeout_or_bad_engine'])
            continue
        errors = inspect(q, reply, expected, tag)
        if errors:
            rows[name] = dict(errors=errors)
        elif q['op']=='settle':
            rows[name] = dict(fee=reply['fee'], pot=reply['pot'], ledger=signature(
                {k:reply[k] for k in expected}))
        else:
            rows[name] = {k:reply[k] for k in ('action','actor','pot','call','raise_to','method','limited',
                'fallback','call_minus_fold') if k in reply}
            if 'prob' in reply:
                rows[name]['distribution'] = dict(zip(reply['actions'],reply['prob']))
    return rows


def difference(a, b):
    if 'errors' in b:
        return ['contract_failure'], None
    if 'errors' in a:
        return ['reference_invalid'], None
    if 'ledger' in a:
        return (['ledger_change'] if a['ledger']!=b['ledger'] else []), None
    flags = []
    if a['action']!=b['action']:
        flags.append('action_change')
    if b.get('limited') and not a.get('limited'):
        flags.append('new_limit')
    if b.get('fallback') and not a.get('fallback'):
        flags.append('new_fallback')
    if 'distribution' not in a or 'distribution' not in b:
        return flags,None
    x,y = a['distribution'],b['distribution']
    tv = sum(abs(x.get(k,0)-y.get(k,0)) for k in sorted(set(x)|set(y)))/2
    if tv>.2:
        flags.append('policy_shift')
    return flags,tv


def compare(manifest, candidate, continuation, iterations=24, recorded=False):
    meta = load_manifest(manifest)
    entries = {k: {f:v[f] for f in ('commit','sha256','continuation','sources_sha256')}
               for k,v in meta['engines'].items()}
    binaries = {k: manifest.parent / item['binary'] for k,item in meta['engines'].items()}
    binaries['candidate'] = candidate
    entries['candidate'] = dict(sha256=digest(candidate.read_bytes()), continuation=continuation)
    samples = list(cases(iterations, recorded))
    runs = {}
    for tag,binary in binaries.items():
        runs[tag] = evaluate(binary.resolve(), tag, entries[tag]['continuation'], samples)
    for tag,binary in binaries.items():
        require(digest(binary.read_bytes())==entries[tag]['sha256'], f'{tag}: engine changed during replay')
    failed = {tag:{k:v['errors'] for k,v in rows.items() if 'errors' in v} for tag,rows in runs.items()}
    pairs = {}
    for old,new in [('v0.2.0','v0.3.0'),('v0.2.0','candidate'),('v0.3.0','candidate')]:
        changes = {}
        counts = {}
        for name,_,_ in samples:
            flags,tv = difference(runs[old][name], runs[new][name])
            if flags or tv:
                changes[name] = dict(flags=flags, tv=tv)
            for flag in flags:
                counts[flag] = counts.get(flag,0)+1
        pairs[old+' -> '+new] = dict(counts=counts, changes=changes)
    return dict(schema='wpk9-regression-v1', engines=entries, cases_sha256=signature(samples),
                recorded=recorded, iterations=iterations, rules=6, cases_per_engine=len(samples),
                contracts_passed=not any(failed.values()), errors=failed, pairs=pairs, evidence=runs,
                scope='Synthetic contract and policy drift only, no net earnings or promotion estimate.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command',required=True)
    make = commands.add_parser('freeze')
    make.add_argument('new_directory',type=Path)
    verify = commands.add_parser('verify')
    verify.add_argument('manifest',type=Path)
    check = commands.add_parser('compare')
    check.add_argument('manifest',type=Path)
    check.add_argument('new_report',type=Path)
    check.add_argument('--candidate', type=Path, default=ROOT/'build/wepoker9')
    check.add_argument('--continuation', choices=['rollout','multiway','research'], default='research')
    check.add_argument('--iterations',type=int,default=24)
    check.add_argument('--recorded',action='store_true')
    args = parser.parse_args()
    if args.command=='compare':
        if args.new_report.exists() or not 1<=args.iterations<=1000000:
            parser.error('use a fresh report name and valid iteration count')
        report = compare(args.manifest,args.candidate,args.continuation,args.iterations,args.recorded)
        write_new(args.new_report,report)
        print(json.dumps(dict(contracts_passed=report['contracts_passed'],cases=report['cases_per_engine'],
                              comparisons={k:v['counts'] for k,v in report['pairs'].items()})))
        return int(not report['contracts_passed'])
    data = freeze(args.new_directory) if args.command=='freeze' else load_manifest(args.manifest)
    print(json.dumps({k:v['sha256'] for k,v in data['engines'].items()}))
    return 0


if __name__=='__main__':
    raise SystemExit(main())
