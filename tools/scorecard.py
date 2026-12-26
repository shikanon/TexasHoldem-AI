#!/usr/bin/env python3
"""Freeze engines and measure HU100 progress on paired, replayed whole deals."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys

from evaluate import evaluate, load, require, MODES, FAMILY, CFR_DIGEST
from league import DEFAULT, ROOT, save

STORE = ROOT/'.local/bench'
VERSIONS, RUNS = STORE/'versions', STORE/'runs'
ENGINE, MODEL = 'build/hu', 'candidate/river-compact.onnx'
OPPONENT = '.local/models/river-compact.onnx'
ORT = '.local/onnx/lib/libonnxruntime.1.dylib'
RULES = 'HU100-50-100-0-0-v1'
BASE = 'a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf'
SOURCES = ['src/'+s+'.cpp' for s in ('game','common','river','lbr','cfr','arena')]
SOURCES += ['include/hu/'+s+'.hpp' for s in ('game','river','policy','lbr','cfr','range','decision')]
SOURCES += ['build/'+s+'.o' for s in ('game','common','river','lbr','cfr','arena')]
BENCH = ['tools/'+s+'.py' for s in ('scorecard','benchmark','performance_gate','evaluate',
         'league','cfr_cache','cfr_bridge','cfr_download')]
BENCH += ['tests/defense_spots.json','build/mine','build/river_audit','build/river_audit_verify','tests/river_audit_ranges.json',ORT]
RANGES = '39f3676f5f3c13fc3aa83a66dad779efe8cf37f4811ddd88767da38dfd8bb80c'
BUDGET, THREADS = 2550, 2
SCHEMA = 'hu100-scorecard-v1'


def digest(path):
    h = sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def hashed(root, paths):
    return {str(p):digest(root/p) for p in paths}


def read(path):
    return json.loads(path.read_text())


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def label(text):
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,79}', text), 'invalid identifier')
    return text


def freeze(name, mode, model):
    """An arena locates its fixed opponent relative to its binary, not --model."""
    root = VERSIONS/label(name)
    require(digest(ROOT/OPPONENT) == BASE, 'need the pinned compact River opponent')
    require(model.is_file(), 'missing candidate model')
    subprocess.run(['make','build/hu'], cwd=ROOT, check=True)
    root.mkdir(parents=True, exist_ok=False)
    for src, dest in [(ROOT/ENGINE,ENGINE), (model,MODEL), (ROOT/OPPONENT,OPPONENT), (ROOT/ORT,ORT)]:
        (root/dest).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, root/dest)
    # Both contestants always use the same verified CFR adapter and assets.
    (root/'tools').symlink_to(ROOT/'tools', target_is_directory=True)
    files = hashed(root, [ENGINE, MODEL, OPPONENT, ORT])
    meta = dict(schema=SCHEMA, name=name, mode=mode, files=files, opponent_sources=hashed(ROOT,SOURCES),
                created=now(), original_model=model.name, rules=RULES)
    save(root/'version.json', meta)
    print(root/'version.json')
    return meta


def version(name):
    root = VERSIONS/label(name)
    meta = read(root/'version.json')
    require(meta['name']==name and meta['schema']==SCHEMA and meta['rules']==RULES and
            meta['mode'] in MODES and (root/'tools').resolve() == ROOT/'tools' and
            meta['files']==hashed(root,[ENGINE,MODEL,OPPONENT,ORT]) and
            meta['files'][OPPONENT]==BASE and meta['files'][ORT]==digest(ROOT/ORT),
            'snapshot content or runtime changed: '+name)
    return meta


def command(args, **kwargs):
    return subprocess.run(list(map(str,args)), cwd=ROOT, check=True, **kwargs)


def allocate_look():
    # Spend alpha before play. A failed or abandoned attempt still consumes a look.
    registry = STORE/'looks'
    registry.mkdir(parents=True, exist_ok=True)
    k = 1
    while True:
        try:
            save(registry/f'{k}.json', dict(look=k, allocated_at=now()))
            return k
        except FileExistsError:
            k += 1


def design(profile, deals):
    if profile=='smoke':
        return 32, 6110935, ['river','tag','odd'], [], None
    pool = DEFAULT+['cfr']
    probes = ['lbr','lbr-wide']
    if profile=='pilot':
        return 2000, 6110936, pool, probes, None
    require(deals is not None and 2000<=deals<=1000000, 'confirm requires --deals 2000..1000000')
    return deals, secrets.randbits(62), pool+probes, [], allocate_look()


def cfr_identity():
    from cfr_cache import CACHE, cache_path, sources
    model = sources()
    prep = read(CACHE/'prepared.json')
    require(prep['model_sha256']==CFR_DIGEST and model['sha256']==CFR_DIGEST and
            prep['entries']==model['entries'] and
            digest(cache_path(model)/'manifest.json')==prep['cache_manifest_sha256'], 'wrong CFR cache')
    return prep['cache_manifest_sha256']


def play(folder, plan, name):
    probe = name in plan['probes']
    n = plan['probe_deals'] if probe else plan['deals']
    seed = plan['probe_seed'] if probe else plan['seed']
    versions = plan['versions']
    # Alternate which snapshot runs first; action RNG streams stay identical.
    sides = list(versions)
    if (plan['opponents']+plan['probes']).index(name) % 2:
        sides.reverse()
    for side in sides:
        snap = versions[side]
        root = VERSIONS/snap['name']
        log = folder/side/(name+'.jsonl')
        argv = [root/ENGINE,'arena','--model',root/MODEL,'--mode',snap['mode'],
                '--seed',seed,'--deals',n,'--threads',THREADS,'--limit-ms',BUDGET,
                '--opponent',name,'--output',log]
        env = dict(os.environ, OMP_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1')
        if name == 'cfr':
            argv.extend(['--cfr-python',sys.executable])
            env['HU100_CFR_CACHE_SHA256'] = plan['cfr_cache']
        command(argv, env=env, stdout=subprocess.DEVNULL)
        config, other, _, info = load(log)
        pinned = CFR_DIGEST if name=='cfr' else BASE if name in ('river','lbr','lbr-wide') else None
        require(config['seed']==str(seed) and config['deals']==n and config['offset']==0 and
                config['mode']==snap['mode'] and not config['wide'] and not config['old'] and
                config['model_sha256']==snap['files'][MODEL] and config['limit_ms']==BUDGET and
                config['threads']==THREADS and name==other and info.get('opponent_sha256')==pinned,
                'wrong player, deal set or opponent')
        command([ROOT/'build/mine',log], stdout=subprocess.DEVNULL)
    print('replayed', name, n, 'deals per version',flush=True)


def solo(folder, side, snap, include_jams=False):
    out = folder/side
    root = VERSIONS/snap['name']
    path = out/'performance.json'
    proc = subprocess.run([sys.executable,'tools/performance_gate.py','--engine',root/ENGINE,
              '--model',root/MODEL,'--mode',snap['mode'],'--output',path,'--threads',str(THREADS),
              '--limit-ms',str(BUDGET),'--expected-model-sha256',snap['files'][MODEL]] +
              (['--include-defense'] if include_jams else []),cwd=ROOT,
              stdout=subprocess.DEVNULL)
    require(proc.returncode in (0,1) and path.exists(), 'invalid performance run')
    perf = read(path)
    require(perf['engine_sha256']==snap['files'][ENGINE] and perf['mode']==snap['mode'] and
            perf['model_sha256']==snap['files'][MODEL] and perf['passed']==(proc.returncode==0),
            'performance run identity or status mismatch')
    with (out/'river.json').open('x') as f:
        # The solver in this evaluation tool must match the candidate binary.
        # The reference is the pinned base network and never runs this solver.
        if snap['mode'] in ('defense','plan','robust'):
            require(digest(ROOT/ENGINE)==snap['files'][ENGINE], 'use matching defense source/build for audit')
        command([ROOT/'build/river_audit','--model',root/MODEL,
                 '--ranges',ROOT/'tests/river_audit_ranges.json'] +
                 (['--policy','defense'] if snap['mode']=='defense' else []), stdout=f)
    river = read(out/'river.json')
    require(river['self_test'] and river['suite']=='hu100-river-6-v1' and
            len(river['cases'])==6 and river['reference_ranges_source_sha256']==BASE,
            'river suite mismatch')
    with (out/'attacks.json').open('x') as f:
        command([ROOT/'build/river_audit_verify',root/MODEL,out/'river.json'], stdout=f)
    require(read(out/'attacks.json')['verified'],'independent attack verification failed')
    perf.pop('rows')
    if snap['mode'] in ('plan','robust'):
        # A base-only audit cannot certify a policy that also changes
        # non-terminal river actions. Keep the original model cross-check.
        with (out/'plan-fixed.json').open('x') as f:
            command([ROOT/'build/plan_fixed','--model',root/MODEL,
                     '--ranges',ROOT/'tests/river_audit_ranges.json','--mode',snap['mode']],stdout=f)
        fixed=read(out/'plan-fixed.json')
        require(fixed['self_test'] and fixed['mode']==snap['mode'] and len(fixed['cases'])==6,'missing plan audit')
        for a,b in zip(river['cases'],fixed['cases']):
            require(a['id']==b['id'] and
                    abs(a['model']['exploitability_pct']-b['model']['exploitability_pct'])<1e-7,
                    'plan audit model or fixture drift')
            a[snap['mode']]=b['new']
        values=[r[snap['mode']]['exploitability_pct'] for r in river['cases']]
        river['summary'][snap['mode']]=dict(exploitability_pct=sum(values)/len(values),worst_pct=max(values))
    selected=snap['mode'] if snap['mode'] in ('plan','defense','robust') else 'model'
    return dict(performance=perf, river=river['summary'], river_policy=selected,
                river_by_case={r['id']:r[selected]['exploitability_pct'] for r in river['cases']})


def comparison(checks):
    if 'old' not in checks:
        return {}
    a,b = [checks[k] for k in ('new','old')]
    require(a['river_by_case'].keys()==b['river_by_case'].keys(), 'spot set differs')
    return dict(river_change_pp={key:x-b['river_by_case'][key] for key,x in a['river_by_case'].items()},
                complex_p95_change_ms=(a['performance']['complex']['p95_ms'] -
                b['performance']['complex']['p95_ms']) if all(t['performance']['complex']['n'] for t in (a,b))
                else None)


def verdict(plan, scores, tests, probe=None):
    candidate = tests['new']
    p = candidate['performance']
    problems = list(p['failures'])
    for r in (scores,probe):
        if r:
            problems += r['runtime_failures_new']
            for name, opp in r['opponents'].items():
                stats = opp['runtime']['new']
                if stats['sampled_peak_mib']>8192:
                    problems.append(name+' memory')
    if not p['passed'] or problems:
        return 'reject', problems or ['performance']
    if 'old' not in tests:
        return 'baseline', ['no reference version']
    previous = tests['old']['performance']
    if not previous['passed'] or p['protocol_sha256']!=previous['protocol_sha256'] or p['host']!=previous['host']:
        return 'inconclusive', ['reference performance or host mismatch']
    if any(o['runtime']['old']['sampled_peak_mib']>8192 or
           any(o['runtime']['old'][k] for k in ('ge_3s','gt_10s','emergencies'))
           for r in (scores,probe) if r for o in r['opponents'].values()):
        return 'inconclusive', ['reference runtime failure']
    a, b = (plan['versions'][s] for s in ('new','old'))
    if (a['files'],a['mode']) == (b['files'],b['mode']):
        if a['mode']=='base' and any(o['delta']['mean'] or o['delta']['sample_sd_bb']
                 for r in (scores,probe) if r for o in r['opponents'].values()):
            return 'reject', ['base self-comparison mismatch']
        return 'same_version', ['no upgrade inference from self-comparison']
    if plan['profile']!='confirm':
        return 'exploratory', ['development data, never promote']
    signal = scores['margin_screen']
    if signal=='reject':
        return 'reject', ['risk or family regression']
    reasons = []
    for side, spec in plan['versions'].items():
        if spec['mode']=='shadow':
            reasons.append(side+' shadow is diagnostic only')
        if tests[side]['performance']['search_coverage_target_met'] is False:
            reasons.append(side+' search coverage below target')
        if spec['mode']=='defense' and tests[side].get('river_policy')!='defense':
            reasons.append(side+' missing defense audit')
        if spec['mode'] in ('plan','robust') and tests[side].get('river_policy')!=spec['mode']:
            reasons.append(side+' missing full river plan audit')
        if spec['mode'] in ('river','hybrid','defense','plan','robust'):
            for name, opp in scores['opponents'].items():
                stats = opp['runtime'][side]
                if not stats['scheduled'] or stats['adopted'] < .95*stats['scheduled']:
                    reasons.append(side+' search adoption below target: '+name)
    if any(f['sample_sd_bb']==0 for f in scores['families'].values()):
        reasons.append('zero-variance family difference')
    for key in ('exploitability_pct','worst_pct'):
        if candidate['river'][candidate.get('river_policy','model')][key] > (
                tests['old']['river'][tests['old'].get('river_policy','model')][key]+1e-7):
            reasons.append('restricted policy regression: '+key)
    for case, value in candidate['river_by_case'].items():
        if value > tests['old']['river_by_case'][case]+1e-7:
            reasons.append('restricted policy regression: '+case)
    if reasons:
        return 'inconclusive', reasons
    if signal=='risk_improvement':
        return 'improved_on_panel', ['worst risk down and all family margins cleared']
    if signal=='noninferior_pending_performance':
        if p['complex']['p95_ms'] <= .8*previous['complex']['p95_ms']:
            return 'faster_on_panel', ['noninferior panel, complex P95 down by at least 20%']
    return 'inconclusive', ['insufficient evidence, retain reference']


def markdown(result):
    p, scores = result['plan'],result['panel']
    lines = ['# HU100 版本评测 · '+p['id'], '',
             '状态 **'+result['verdict']+'**。判定依据见同目录 report.json。', '',
             f"组别 `{p['profile']}`，每个对手 {p['deals']:,} 副，主面板共 {scores['hands']:,} 手。每副固定座位底牌与公共牌，交换双方再打一手。",
             '配对差为候选减参考。下表单个对手的 95% 区间用于描述，判定使用跨对手及家族同时区间。', '',
             '| 对手 | 候选 bb/100 | 参考 bb/100 | 候选收益或配对差的 95% 区间 |',
             '| --- | ---: | ---: | ---: |']
    def row(label, opp):
        old = format(opp['old']['mean'], '+.2f') if 'old' in opp else '—'
        a,b = opp.get('delta', opp['new'])['t95']
        lines.append(f"| {label} | {opp['new']['mean']:+.2f} | {old} | [{a:+.2f}, {b:+.2f}] |")
    for name, opp in scores['opponents'].items():
        row(name, opp)
    if result['probe']:
        for name,opp in result['probe']['opponents'].items():
            row(name+'（单列探针）',opp)
        lines.extend(['',f"LBR 探针每个对手另打 {p['probe_deals']} 副，不并入主面板。"])
    lines.extend(['','## 对手家族与最坏风险','',
                  '家族按组内等权汇总。下表在有参考版本时列出候选减参考，否则为候选本身。',
                  '', '| 家族 | 均值 bb/100 | 同时置信区间 |','| --- | ---: | ---: |'])
    for group, stats in scores['families'].items():
        a,b = stats['simultaneous95']
        lines.append(f"| {group} | {stats['mean']:+.2f} | [{a:+.2f}, {b:+.2f}] |")
    risk = scores['risk'].get('delta',scores['risk']['new'])
    lo,hi=risk['simultaneous95']
    lines.extend(['', f"最坏风险或其变化为 {risk['estimate']:+.2f} bb/100，同时区间 [{lo:+.2f}, {hi:+.2f}]，越低越好。本轮总错误率预算 {p['alpha']:.4%}。",
                  '', '## 局部数学与时限','',
                  '| 版本 | 六个河牌局面平均可利用度（根底池 %） | 复杂 P95 ms | 最慢热请求 ms | 冷请求 ms | 采样峰值 MiB |',
                  '| --- | ---: | ---: | ---: | ---: | ---: |'])
    for side,t in result['checks'].items():
        perf = t['performance']
        def fmt(x):
            return '—' if x is None else f'{x:.2f}'
        lines.append('| '+' | '.join([p['versions'][side]['name'],
                     fmt(t['river'][t.get('river_policy','model')]['exploitability_pct']), fmt(perf['complex']['p95_ms']),
                     fmt(perf['warm']['max_ms']), fmt(perf['cold_ms']), fmt(perf['sampled_peak_mib'])])+' |')
    lines += ['', '河牌评测使用固定范围和受限动作树。defense 额外计入离线完成的河牌全下防守。plan 与 robust 重建整条公共河牌策略。其他模式只评基础权重。性能测试是单桌样本，峰值来自采样。主面板的最坏风险只覆盖已测对手。',
              '', '详情见同目录的 report.json、plan.json 及各版本子目录。']
    return '\n'.join(lines)+'\n'


def run(args):
    ident = label(args.run_id)
    folder = RUNS/ident
    require(not folder.exists(), 'run id already used')
    require(args.profile=='confirm' or args.deals is None, '--deals is only for confirm')
    require(args.profile!='confirm' or args.reference, 'confirm requires --reference')
    require(digest(ROOT/'tests/river_audit_ranges.json')==RANGES,'unexpected reference ranges')
    versions = {'new':version(args.candidate)}
    if args.reference:
        versions['old'] = version(args.reference)
    require(all(s['opponent_sources']==hashed(ROOT,SOURCES) for s in versions.values()),
            'incompatible arena, opponent or rules sources; start a new panel')
    require(args.jobs==1 or all(s['mode']=='base' for s in versions.values()),
            'run search policies serially (--jobs 1)')
    if any(v['mode']=='defense' for v in versions.values()):
        require(all(v['mode'] in ('base','defense') for v in versions.values()),
                'defense audit supports only base or matching defense builds')
        require(all(v['mode']!='defense' or v['files'][ENGINE]==digest(ROOT/ENGINE)
                    for v in versions.values()),'wrong engine for defense audit')
    assets=BENCH+(['build/plan_fixed'] if any(v['mode'] in ('plan','robust') for v in versions.values()) else [])
    bench = hashed(ROOT,assets)
    cache = None if args.profile=='smoke' else cfr_identity()
    n, seed, pool, probes, look = design(args.profile,args.deals)
    plan = dict(schema=SCHEMA, id=ident, started=now(), profile=args.profile, rules=RULES,
                versions=versions, opponents=pool, family={k:FAMILY[k] for k in pool},
                seed=str(seed), deals=n, probe_seed=str(seed+1_000_000), probes=probes, probe_deals=32,
                jobs=args.jobs, budget_ms=BUDGET, threads=THREADS, bench=bench, cfr_cache=cache,
                looks=look, alpha=.05/(look*(look+1)) if look else .05, bootstrap=2000,
                endpoint='worst attacker gain clipped at zero, full fixed pool',
                risk_improve_lt=0, risk_regression_gt=1, minimum_family_delta=-2,
                policy='fixed n, no exclusions, no early success, no automatic promotion')
    folder.mkdir(parents=True)
    save(folder/'plan.json',plan)
    checks = {}
    for side, snap in versions.items():
        print('serial performance and river audit',snap['name'],flush=True)
        (folder/side).mkdir()
        checks[side] = solo(folder, side, snap, any(v['mode']=='defense' for v in versions.values()))
    with ThreadPoolExecutor(max_workers=args.jobs) as workers:
        list(workers.map(lambda name:play(folder,plan,name), probes+pool))
    require(bench==hashed(ROOT,assets) and all(version(v['name'])==v for v in versions.values())
            and read(folder/'plan.json')==plan, 'protocol drift during run')
    def panel(names):
        def paths(side):
            return [folder/side/(name+'.jsonl') for name in names]
        return evaluate(paths('new'), draws=plan['bootstrap'], alpha=plan['alpha'],
                        reference_paths=paths('old') if 'old' in versions else None)
    scores = panel(pool)
    probes = panel(probes) if probes else None
    decision, reasons = verdict(plan,scores,checks,probes)
    result = dict(plan=plan, checks=checks, panel=scores, probe=probes, comparison=comparison(checks),
                  verdict=decision, reasons=reasons, completed=now())
    save(folder/'report.json',result)
    with (folder/'report.md').open('x') as f:
        f.write(markdown(result))
    save(folder/'checksums.json', hashed(folder,sorted(p.relative_to(folder)
        for p in folder.rglob('*') if p.is_file())))
    verify(folder)
    print(folder/'report.md',decision,flush=True)
    return decision


def verify(folder):
    index = read(folder/'checksums.json')
    files = {str(p.relative_to(folder)) for p in folder.rglob('*') if p.is_file()}
    require(files==set(index)|{'checksums.json'} and {'plan.json','report.json','report.md'}<=set(index)
            and hashed(folder,index)==index, 'incomplete or changed run: '+folder.name)
    result = read(folder/'report.json')
    require(result['plan']==read(folder/'plan.json') and result['plan']['id']==folder.name,
            'plan mismatch')
    return result


def history():
    print('run\tprofile\tcandidate\treference\tpanel risk\tfamily-weighted mean or delta\triver %\tcomplex P95 ms\tverdict')
    for p in sorted(RUNS.glob('*/plan.json'),key=lambda p:read(p)['started']):
        if not (p.parent/'checksums.json').exists():
            print(p.parent.name,'incomplete',sep='\t')
            continue
        r=verify(p.parent)
        v,s,t=r['plan']['versions'],r['panel'],r['checks']['new']
        print(p.parent.name,r['plan']['profile'],v['new']['name'],v.get('old',{}).get('name','-'),
              round(s['risk']['new']['estimate'],3),round(s['equal_family_mean']['mean'],3),
              round(t['river'][t.get('river_policy','model')]['exploitability_pct'],4),t['performance']['complex']['p95_ms'],
              r['verdict'],sep='\t')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest='cmd',required=True)
    f=sub.add_parser('freeze')
    f.add_argument('name')
    f.add_argument('--mode',choices=sorted(MODES),default='base')
    f.add_argument('--model',type=Path,default=ROOT/OPPONENT)
    r=sub.add_parser('run')
    r.add_argument('run_id')
    r.add_argument('--candidate',required=True)
    r.add_argument('--reference')
    r.add_argument('--profile',choices=('smoke','pilot','confirm'),default='smoke')
    r.add_argument('--deals',type=int)
    r.add_argument('--jobs',type=int,choices=range(1,9),default=1)
    sub.add_parser('history')
    sub.add_parser('verify').add_argument('run_id')
    args=parser.parse_args()
    if args.cmd=='freeze':
        freeze(args.name,args.mode,args.model)
    elif args.cmd=='history':
        history()
    elif args.cmd=='verify':
        print(verify(RUNS/label(args.run_id))['verdict'])
    else:
        return int(run(args)=='reject')
    return 0


if __name__=='__main__':
    sys.exit(main())
