"""Independently reconstruct deal overlap, payoffs, family t intervals and timings.

The native verifier deals with poker legality and side pots. This second audit
does not query a policy or consult the native evaluator. Only hashes and aggregate
counters leave the machine. Run python3 -B tests/wpk2_context_audit.py ContextExam1
"""
from collections import Counter, defaultdict
from functools import lru_cache
import json
import math
from pathlib import Path
import sys
from wpk2_hybrid_audit import deck
from wpk2_recalibrated_audit import (
    BASE, manifest, blocks, check, session, contrast, compare, compact,
)

ARMS = ['active', 'full', 'v1', 'v2', 'v3']
PANELS = ['Abrupt', 'Stagger', 'Return', 'Stable']
# These generators produced the earlier training and assessment deals.
PRIOR = ['HybridDev2', 'CalDev1', 'HybridExam1', 'CalExam1', 'OfflineExam1',
         'FullExam1', 'CapacityExam1', 'ContextPilot1']


@lru_cache(None)
def family_cutoff(df):
    # Integrate t density after substituting t=sqrt(df)*tan(theta).
    def integral(theta):
        s, c = math.sin(theta), math.cos(theta)
        a, b = theta, s
        for k in range(2, df):
            a, b = b, ((k-1)*a+s*c**(k-1))/k
        return a if df == 1 else b
    lo, hi = 0, math.pi/2
    target = (1-.05/6)*integral(hi)
    for _ in range(55):
        mid = (lo+hi)/2
        if integral(mid) < target:
            lo = mid
        else:
            hi = mid
    return math.sqrt(df)*math.tan(hi)


def prior_deals():
    prior, seen = {}, set()
    for name in PRIOR:
        plan = json.loads((BASE/name/'plan.json').read_bytes())
        c = plan['config']
        before = len(seen)
        for b in range(c['blocks']):
            domain = compact(['wpk9.v1', c['phase'], b])
            seen.update(deck(c['seed'], domain, i+1) for i in range(c['hands']))
        prior[name] = len(seen)-before
        check(prior[name] == c['blocks']*c['hands'], 'unexpected old deck overlap')
    return prior, seen


def paired(chips, hands, adjust):
    d = contrast(chips, hands)
    d['leaveOneOut'] = {k:d['leaveOneOut'][k] for k in ('min','max')}
    if adjust:
        half = family_cutoff(len(chips)-1)*d['se']
        d['simultaneous95'] = dict(mean=d['mean'], se=d['se'],
            lower=d['mean']-half if half else None, upper=d['mean']+half if half else None)
    return d


def latency(times, budget_ms):
    """Only wall times are defined in these slices, not strategy weights."""
    ordered = sorted(times)
    n = len(ordered)
    result = dict(decisions=n, overBudget=sum(t>budget_ms*1000 for t in times),
                  atLeast3000Ms=sum(t>=3000000 for t in times))
    for field,p in [('p50Ms',50),('p95Ms',95),('p99Ms',99),('maxMs',100)]:
        result[field] = ordered[(p*n-1)//100]/1000 if n else None
    return result


def first_divergence(panel, hero, cut, counts):
    """V2 and V3 must share a path up to a multiway postflop opportunity.

    Treat only the FIRST mismatch per table as coming from identical history.
    After that point both stacks and the opponent information can diverge.
    """
    a,b = (panel['results'][k][0]['ledger'] for k in ('v2','v3'))
    for i,(left,right) in enumerate(zip(a,b)):
        u,v = left['request'],right['request']
        check(u['stack']==v['stack'], 'stacks diverged before first mismatch')
        if u['actions']==v['actions']:
            check(left['net']==right['net'],'different settlement of identical actions')
            continue
        j=0
        for (s,x),(t,y) in zip(u['actions'],v['actions']):
            check(s==t,'seat divergence before action')
            if x!=y:
                l,r = left['turns'][j],right['turns'][j]
                live,street = l['live'],l['street']
                check(i>=cut and s==hero and street==r['street']!='pre' and
                      live==r['live']>=3 and l['action']==x and r['action']==y,
                      'new action outside the V3 gate')
                counts['diverged'] += 1
                counts[street] += 1
                counts['players'+str(live)] += 1
                counts['transition_'+x[0]+'_'+y[0]] += 1
                counts['sharedHands'] += i-cut
                return
            j += s==hero
        raise ValueError('unpaired action length')
    counts['unchanged'] += 1
    counts['sharedHands'] += len(a)-cut


def audit(folder, matched, before):
    c, saved = manifest(folder)
    prior, seen = before
    used = seen.copy()
    labels = PANELS[:1] if matched else PANELS
    arms = [x for x in ARMS if not matched or x != 'full']
    check(c['lineups']==labels and list(c['arms'])==arms and c['blocks']==64 and
          c['depth_bb']==100 and c['balance']=='carry' and c['room_ids']==[0] and
          c['seed']==67005893 and c['phase']=='holdout' and c['history']=='ledger' and
          c['switch_at']==200 and c['hands']==500 and c['rotations']==1, 'wrong protocol')
    scores = saved['scores']
    windows = dict(post=(200,500), postMulti=(200,500), early=(200,250),
                   mid=(250,350), late=(350,500))
    if not matched:
        windows.update(all=(0,500), multi=(0,500), stable=(0,500))
    tables = {k:labels if k in ('all','multi') else ['Stable'] if k=='stable'
              else [l for l in labels if l!='Stable'] for k in windows}
    totals, included, times = defaultdict(list), Counter(), defaultdict(list)
    # Decompose the already defined multiway endpoint. Compare contributions
    # on the same all-hand denominator, never two selected conditional means.
    parts = ('three', 'fourPlus', 'opportunity', 'noOpportunity')
    groups = ['postMulti'] if matched else ['multi','postMulti']
    cells, counts = defaultdict(list), Counter()
    verified = 0
    divergence = Counter()
    for b, panels, deals, cards in blocks(folder, c, saved, used):
        hero = (b+2)%9
        sums = Counter()
        for p in panels:
            first_divergence(p,hero,200 if matched else 0,divergence)
            label = p['label']
            reference = p['results']['active'][0]
            for arm in arms:
                row = p['results'][arm][0]
                net = session(row, p, c, b%9, deals, cards)
                verified += len(net)
                if matched and arm!='active':
                    for i in range(200):
                        for key in ('request','net','fee','adjustments'):
                            check(row['ledger'][i][key]==reference['ledger'][i][key], 'prefix mismatch')
                    check(row['ledger'][200]['request']['stack']==reference['ledger'][200]['request']['stack'],
                          'different stacks at intervention')
                meta = row['stats']['adapters'][str(hero)]
                live = meta['flopLive']
                check(len(live)==500 and all(x in (0,2,3,4,5,6,7,8,9) for x in live),'bad flop mask')
                for k,(lo,hi) in windows.items():
                    if label not in tables[k]:
                        continue
                    selected = [net[i] for i in range(lo,hi) if k not in ('multi','postMulti') or live[i]>=3]
                    sums[k,arm] += sum(selected)
                    included[k,arm] += len(selected)
                    if k in groups:
                        for i in range(lo,hi):
                            if live[i]<3:
                                continue
                            acts = any(t['street']!='pre' and t['live']>=3
                                       for t in row['ledger'][i]['turns'])
                            for part in (parts[int(live[i]>3)],parts[2+int(not acts)]):
                                sums[k,arm,part] += net[i]
                                counts[k,arm,part] += 1
                times['all',arm].extend(row['times'])
                if not matched:
                    turns = [t for h in row['ledger'] for t in h['turns']]
                    check(len(turns)==len(row['times']),'decision time alignment')
                    times['multi',arm].extend(dt for t,dt in zip(turns,row['times'])
                                              if t['street']!='pre' and t['live']>=3)
                if label!='Stable':
                    skip = sum(len(e['turns']) for e in row['ledger'][:200])
                    times['post',arm].extend(row['times'][skip:])
                trace = meta['trace']
                check(trace['worlds']>=0 and trace['replies']>=trace['reraises']>=0 and
                      (arm=='v3' or not trace['worlds']) and
                      (arm in ['v2','v3'] or not trace['personal']), 'unexpected version')
        for k in windows:
            for arm in arms:
                totals[k,arm].append(sums[k,arm])
                if k in groups:
                    for part in parts:
                        cells[k,arm,part].append(sums[k,arm,part])
                    for x,y in (parts[:2],parts[2:]):
                        check(sums[k,arm,x]+sums[k,arm,y]==sums[k,arm], 'incomplete contribution')
    checks = 0
    contributions = {}
    for k,(lo,hi) in windows.items():
        n = len(tables[k])*(hi-lo)
        target = scores[k] if k in scores else scores['windows'][k]
        if k in groups:
            contributions[k] = {}
            for part in parts:
                out = contributions[k][part] = dict(arms={},delta={})
                ref = cells[k,'active',part]
                for arm in arms:
                    amounts = cells[k,arm,part]
                    out['arms'][arm] = dict(count=counts[k,arm,part],chips=sum(amounts),
                                           bb100=sum(amounts)*100/(6*64*n))
                    if arm!='active':
                        out['delta'][arm] = paired([a-b for a,b in zip(amounts,ref)],n,False)
        for arm in arms:
            x = totals[k,arm]
            compare(dict(chips=sum(x),included=included[k,arm],hands=n*64,bb100=sum(x)*100/(6*64*n)),
                    target['arms'][arm], k+' '+arm)
            if arm!='active':
                adjust = k in ('multi','post') and arm!='full' and not matched
                compare(paired([a-b for a,b in zip(x,totals[k,'active'])], n, adjust),
                        target['delta'][arm], k+' '+arm+' difference')
                checks += 1
        compare(paired([a-b for a,b in zip(totals[k,'v3'],totals[k,'v2'])],n,False),
                target['v3MinusV2'], k+' joint')
        checks += 1
    for (k,arm),ts in times.items():
        if matched and k=='all':
            continue
        compare(latency(ts,c['budget_ms']),
                scores['timing' if k=='all' else k+'Timing'][arm], k+' time '+arm)
    check(verified==saved['verified'] and len(used)-len(seen)==32000, 'wrong ledger totals')
    check(divergence['diverged']+divergence['unchanged']==len(labels)*64,'incomplete V3 check')
    return dict(planHash=saved['planHash'],verified=verified,pairedChecks=checks,v3FirstChange=divergence,
                contributions=contributions,
                deals=len(used)-len(seen), prior=prior,overlap=0,
                matchedPrefixHands=200*64*3 if matched else 0)


if __name__=='__main__':
    key, = sys.argv[1:]
    check(Path(key).name==key and key not in ('','.','..'),'expected trial name')
    prior = prior_deals()
    folder = BASE/key
    print(compact(dict(main=audit(folder,False,prior),matched=audit(folder/'matched',True,prior))))
