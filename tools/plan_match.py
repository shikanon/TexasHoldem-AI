#!/usr/bin/env python3
"""Exploratory whole-hand HU100 matches on a fresh, locked common deck stream.

.local/cfr-env/bin/python -B tools/plan_match.py NEW_DIR --deals 256 \
    --candidate hu100-v1.4.0 --reference hu100-v1.3.1 --opponents river cfr maniac lbr lbr-wide
Add --prepare to lock only. Use NEW_DIR --resume for the same plan, or
NEW_DIR --verify to replay and recompute without starting any matches.
"""
import argparse
from collections import Counter
import fcntl
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

import defense_validation as dv
import scorecard as sc
from evaluate import FAMILY, CFR_DIGEST, describe, evaluate, finite, load, records, require
from strength_review import GROUPS, cfr_group, group_summary, latency

SCHEMA = 'hu100-whole-plan-match-v1'
SIDES = ('new', 'old')
ASSETS = ['tools/'+key+'.py' for key in ('plan_match', 'scorecard', 'evaluate', 'league',
          'strength_review', 'defense_validation', 'defense_holdout', 'scenarios',
          'cfr_cache', 'cfr_bridge', 'cfr_download')] + ['tests/slumbot_replay.py', 'build/mine', sc.ORT]


def publish(path, value):
    """Create once. Interruption never leaves a partially written final file."""
    content = value if isinstance(value, str) else json.dumps(value, indent=2, allow_nan=False)+'\n'
    if path.exists():
        require(not path.is_symlink() and path.read_text()==content, 'changed '+path.name)
        return
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, prefix='.writing-') as f:
        f.write(content)
        f.flush()
        os.link(f.name, path)


def validate(plan):
    versions = plan['versions']
    pool = plan['opponents']
    require(plan['schema']==SCHEMA and plan['rules']==sc.RULES and
            plan['threads']==sc.THREADS and plan['budget_ms']==sc.BUDGET and
            type(plan['deals']) is int and 2<=plan['deals']<=1_000_000 and
            pool and len(set(pool))==len(pool) and set(pool)<=set(FAMILY)-{'cfr-menu'} and
            plan['probes']==[], 'invalid plan')
    require(tuple(versions)==SIDES and (versions['new']['mode'],versions['old']['mode']) in
            {('plan','defense'),('plan','base'),('robust','plan'),('multi','robust')} and
            versions['new']['name']!=versions['old']['name'], 'wrong comparison')
    require(plan['assets']==sc.hashed(sc.ROOT,ASSETS) and
            plan['cfr_cache']==(sc.cfr_identity() if 'cfr' in pool else None), 'evaluator or cache drift')
    sources = sc.hashed(sc.ROOT, sc.SOURCES)
    for snap in versions.values():
        require(sc.version(snap['name'])==snap and snap['opponent_sources']==sources and
                snap['files'][sc.OPPONENT]==sc.BASE, 'incompatible snapshots or opponents')


def prepare(folder, candidate, reference, deals, opponents):
    plan = dict(schema=SCHEMA, id=folder.name, planned=sc.now(), rules=sc.RULES,
                versions=dict(new=sc.version(candidate), old=sc.version(reference)),
                opponents=opponents, probes=[], deals=deals, seed=str(secrets.randbits(62)),
                threads=sc.THREADS, budget_ms=sc.BUDGET, assets=sc.hashed(sc.ROOT, ASSETS),
                cfr_cache=sc.cfr_identity() if 'cfr' in opponents else None,
                bootstrap=2000, bootstrap_seed=secrets.randbits(32),
                endpoint='All hands. Candidate minus reference bb/100. Mean over two seats per deal, '
                         'then equal opponents within family and equal families. Common deals across opponents.',
                intervals='Paired Student t. Bonferroni 5% shared by two means and one delta per opponent, '
                          'one delta per family and one overall delta. Lookup subgroups are descriptive.',
                scope='Exploratory. No exclusions, early success, promotion, or change to confirm gate.')
    validate(plan)
    folder.mkdir(parents=True, exist_ok=False)
    publish(folder/'plan.json',plan)
    publish(folder/'locked.json',dict(plan_sha256=sc.digest(folder/'plan.json')))
    print('locked',folder/'plan.json',flush=True)


def check_log(path, plan, name, side):
    header, opponent, _, info = load(path)
    snap = plan['versions'][side]
    expected = CFR_DIGEST if name=='cfr' else sc.BASE if name in ('river','lbr','lbr-wide') else None
    require(header['mode']==snap['mode'] and header['model_sha256']==snap['files'][sc.MODEL] and
            header['seed']==plan['seed'] and header['deals']==plan['deals'] and
            header['threads']==plan['threads'] and header['limit_ms']==plan['budget_ms'] and
            header['rules']==plan['rules'] and not header['offset'] and not header['old'] and
            not header['wide'] and opponent==name and info.get('opponent_sha256')==expected,
            'wrong version, seed, budget or opponent')


def collect_logs(folder,plan,verify_only):
    """The arena refuses overwrites. A partial log fails validation, never rerolls."""
    sealed = {}
    for i,name in enumerate(plan['opponents']):
        for side in (SIDES if not i%2 else reversed(SIDES)):
            path = folder/side/(name+'.jsonl')
            stamp = path.with_suffix('.digest.json')
            require(not path.is_symlink() and not path.parent.is_symlink(),'linked log')
            if not path.exists():
                require(not verify_only and not stamp.exists(), 'missing or removed log')
                validate(plan)
                path.parent.mkdir(exist_ok=True)
                sc.play(folder,dict(plan,versions={side:plan['versions'][side]}),name)
            digest = sc.digest(path)
            require(not verify_only or stamp.exists(), 'missing receipt')
            check_log(path,plan,name,side)
            # A crash after writing the footer can precede the original replay.
            sc.command([sc.ROOT/'build/mine',path],stdout=subprocess.DEVNULL)
            require(sc.digest(path)==digest,'log changed during replay')
            publish(stamp,dict(plan=sc.digest(folder/'plan.json'),log=digest))
            sealed[str(path.relative_to(folder))] = digest
    return sealed


def streets(actions):
    """Only needed after full legality and settlement checks by replay()."""
    street,first = 0,True
    for action in actions:
        yield street
        if not first and action in ('c','x'):
            first,street = True,street+1
        else:
            first = False


class Arm:
    def __init__(self,mode,n,cfr):
        self.mode = mode
        self.groups = {g:([0]*n,[0]*n) for g in GROUPS} if cfr else {}
        self.statuses = Counter()
        self.all, self.scheduled, self.river = [], [], []
        self.live = self.adopted = self.adopted_hands = self.emergencies = self.interpolations = 0

    def hand(self,hand,seat,index,sign):
        jam = dv.replay(hand,seat,sign) is not None
        phases = list(streets(hand['actions']))
        self.live += 3 in phases
        self.interpolations += hand['lbr_interpolations']
        used = False
        for event,source,status,ms,_ in hand['decisions']:
            river = phases[event]==3
            scheduled = ((self.mode in ('plan','robust','multi') and river) or
                         (self.mode=='defense' and jam and event==len(phases)-1))
            if status=='ok_multi_approx':
                require(self.mode=='multi' and source=='experimental_dcfr','bad approximate event')
            require(source in ('river_v3','experimental_dcfr','emergency') and
                    (source!='experimental_dcfr' or (scheduled and status in ('ok','ok_multi_approx'))) and
                    (source=='emergency' or scheduled==(status!='not_requested')), 'invalid search trace')
            self.all.append(ms)
            if river:
                self.river.append(ms)
            if scheduled:
                self.scheduled.append(ms)
                self.statuses[status]+=1
            self.emergencies += source=='emergency'
            self.adopted += source=='experimental_dcfr'
            used |= source=='experimental_dcfr'
        self.adopted_hands += used
        if not self.groups:
            return None
        key = cfr_group(hand['cfr_trace'])
        counts,net = self.groups[key]
        counts[index]+=1
        net[index]+=hand['net']
        return key

    def summary(self,stats):
        counts = dict(scheduled=len(self.scheduled), adopted=self.adopted, emergencies=self.emergencies,
                      statuses=dict(self.statuses), decisions=len(self.all), max_ms=max(self.all,default=0),
                      ge_3s=sum(ms>=3000 for ms in self.all), gt_10s=sum(ms>10000 for ms in self.all))
        require(all(stats[k]==v for k,v in counts.items()) and
                self.adopted-self.statuses['ok_multi_approx']<=stats['certified_local']<=self.statuses['ok'] and
                finite(stats['sampled_peak_mib']) and stats['sampled_peak_mib']>=0, 'footer mismatch')
        return dict(live_river_hands=self.live, adopted_hands=self.adopted_hands,
                    adoption=self.adopted/len(self.scheduled) if self.scheduled else None,
                    lbr_interpolations=self.interpolations, latency=latency(self.all),
                    scheduled_latency=latency(self.scheduled), river_latency=latency(self.river),
                    groups={k:group_summary(*v) for k,v in self.groups.items()})


def enrich(folder,plan,name,row,signs,comparisons):
    paths = {k:folder/k/(name+'.jsonl') for k in SIDES}
    arms = {k:Arm(plan['versions'][k]['mode'],len(signs),name=='cfr') for k in SIDES}
    changes = mismatched = changed_deals = 0
    deltas = []
    with paths['new'].open() as a, paths['old'].open() as b:
        streams = dict(new=records(a),old=records(b))
        for it in streams.values():
            next(it)
        for i,sign in enumerate(signs):
            pairs = {}
            for k,it in streams.items():
                entry = next(it)
                require(entry['index']==i,'deal mismatch')
                pairs[k] = {h['seat']:h for h in entry['new']}
            diff = 0
            changed = False
            for seat in (0,1):
                new,old = (pairs[k][seat] for k in SIDES)
                groups = [arms[k].hand(pairs[k][seat],seat,i,sign) for k in SIDES]
                mismatched += groups[0]!=groups[1]
                changed |= new['actions']!=old['actions']
                changes += new['actions']!=old['actions']
                diff += new['net']-old['net']
            deltas.append(diff/2)
            changed_deals += changed
    summary = describe(deltas,comparisons)
    require(summary['t95']==row['delta']['t95'],'inconsistent paired estimate')
    row['delta']['simultaneous95'] = summary['simultaneous95']
    row.update(changed_hands=changes, changed_deals=changed_deals,
               replay={k:arms[k].summary(row['runtime'][k]) for k in SIDES})
    if name=='cfr':
        row['lookup_group_changed_hands'] = mismatched


def report(folder, plan):
    pool = plan['opponents']
    # Allocate part of the same 5% family to per-opponent paired deltas,
    # which evaluate() ordinarily treats as pointwise diagnostics.
    primary = 2*len(pool)+len({FAMILY[name] for name in pool})+1
    total = primary+len(pool)
    def paths(side):
        return [folder/side/(name+'.jsonl') for name in pool]
    panel = evaluate(paths('new'),reference_paths=paths('old'), draws=plan['bootstrap'],
                     seed=plan['bootstrap_seed'], alpha=.05*primary/total)
    panel['bonferroni'] = dict(comparisons=total,familywise_alpha=.05)
    signs = [dv.showdown(dv.deal(int(plan['seed']),i)) for i in range(plan['deals'])]
    for name, row in panel['opponents'].items():
        enrich(folder,plan,name,row,signs,total)
    failures = [f'{name}/{side}' for name,row in panel['opponents'].items()
                for side in SIDES for s in [row['runtime'][side]]
                if s['emergencies'] or s['ge_3s'] or s['gt_10s'] or s['sampled_peak_mib']>8192]
    return dict(plan=plan,panel=panel,verdict='exploratory',resource_failures=failures,
                verified=True,group_note='CFR groups are separate per version. Selection can differ. '
                'Use each arm independently. Zero observed variance cannot prove equality.')


def finish(folder,verify_only=False):
    path = folder/'plan.json'
    with path.open() as handle:
        fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
        plan = sc.read(path)
        require(plan['id']==folder.name and sc.read(folder/'locked.json')==
                {'plan_sha256':sc.digest(path)},'changed run plan')
        validate(plan)
        if (folder/'checksums.json').exists():
            sc.verify(folder)
            verify_only = True
        elif verify_only:
            raise ValueError('unfinished match')
        sealed = collect_logs(folder,plan,verify_only)
        result = report(folder,plan)
        validate(plan)
        require(sc.read(path)==plan and sc.hashed(folder,sealed)==sealed,'plan or log drift')
        dst = folder/'report.json'
        result['completed'] = sc.read(dst)['completed'] if dst.exists() else sc.now()
        publish(dst,result)
        d = result['panel']['equal_family_mean']
        text = (f"# HU100 整局配对实验 · {folder.name}\n\n每个对手 {plan['deals']} 副牌，每副交换座位。"
                f"候选减参考的家族等权收益为 {d['mean']:+.3f} bb/100，"
                f"同时区间 [{d['simultaneous95'][0]:+.3f}, {d['simultaneous95'][1]:+.3f}]。"
                "本轮仅供研究，CFR 查表分组按版本分别统计。\n")
        publish(folder/'report.md',text)
        if not verify_only:
            publish(folder/'checksums.json',sc.hashed(folder,sorted(p.relative_to(folder)
                    for p in folder.rglob('*') if p.is_file())))
        sc.verify(folder)
        print(text)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    action = parser.add_mutually_exclusive_group()
    for option in ('prepare','resume','verify'):
        action.add_argument('--'+option,action='store_true')
    parser.add_argument('--candidate')
    parser.add_argument('--reference')
    parser.add_argument('--deals',type=int)
    parser.add_argument('--opponents',nargs='+')
    args = parser.parse_args()
    folder = args.folder.resolve()
    if args.resume or args.verify:
        require(all(x is None for x in (args.candidate,args.reference,args.deals,args.opponents)),
                'locked plan cannot be changed')
    else:
        prepare(folder,args.candidate or 'hu100-v1.4.0',args.reference or 'hu100-v1.3.1',
                args.deals if args.deals is not None else 256,args.opponents or ['river','cfr','maniac'])
    if not args.prepare:
        finish(folder,args.verify)


if __name__=='__main__':
    main()
