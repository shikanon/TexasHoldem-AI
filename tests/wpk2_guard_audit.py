"""Independent Python replay of Guard V4 deal blocks, routes and inference.

Use python3 -B tests/wpk2_guard_audit.py GuardExam2 > .local/wpk2/GuardExam2/audit.json
after the native trial closes. No policy is run and no raw cards are exported.
The native referee checks legal actions, showdown hands and side pots.
"""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from functools import lru_cache
import json
import math
from pathlib import Path
from wpk2_recalibrated_audit import (
    BASE, check, compact, deck, manifest, blocks, session, contrast, compare,
)
from wpk2_context_audit import prior_deals, latency


ARMS = ['active','v2','v4']
PANELS = ['Abrupt','Gradual','Return','Stable']
WINDOWS = dict(all=(0,500),multi=(0,500),post=(200,500),postMulti=(200,500),
               early=(200,250),mid=(250,350),late=(350,500),stable=(0,500))
PARTS = ('three','fourPlus','opportunity','noOpportunity')
FIELDS = ('decisions','attempted','accepted','errors','moved','signal','mix','edge')


def earlier():
    prior, seen = prior_deals()
    # GuardControlsPilot1 and GuardSmoke1 use the same 25 physical deals.
    # The historical ContextExam1 continuation replay likewise reuses its main deals.
    for label in ['ContextExam1','GuardSmoke1']:
        cfg = json.loads((BASE/label/'plan.json').read_bytes())['config']
        n = len(seen)
        for b in range(cfg['blocks']):
            domain = compact(['wpk9.v1',cfg['phase'],b])
            seen.update(deck(cfg['seed'],domain,t+1) for t in range(cfg['hands']))
        prior[label] = len(seen)-n
        check(prior[label]==cfg['blocks']*cfg['hands'],'unexpected earlier overlap')
    return prior, seen


@lru_cache(None)
def cutoff(df):
    # t = sqrt(df)*tan(theta), integrate cos(theta)^(df-1) by parts.
    # Family 95% for two two-sided tests, i.e. 97.5% individual coverage.
    def integral(theta):
        s,c = math.sin(theta),math.cos(theta)
        a,b = theta,s
        for j in range(2,df):
            a,b = b,((j-1)*a+s*c**(j-1))/j
        return b
    lo, hi = 0, math.pi/2
    target = .975*integral(hi)
    for _ in range(55):
        mid = (lo+hi)/2
        if integral(mid)<target:
            lo = mid
        else:
            hi = mid
    return math.sqrt(df)*math.tan(hi)


def paired(chips,hands,adjust=False):
    d = contrast(chips,hands)
    d['leaveOneOut'] = {k:d['leaveOneOut'][k] for k in ('min','max')}
    if adjust:
        half = cutoff(len(chips)-1)*d['se']
        d['simultaneous95'] = dict(mean=d['mean'],se=d['se'],
            lower=d['mean']-half if half else None,upper=d['mean']+half if half else None)
    return d


def flop_live(q,hero):
    """Classify the flop from the action prefix alone, including short all-ins."""
    if not q['board']:
        return 0
    left = [s-3 for s in q['stack']]
    bets = [0]*9
    bets[(q['button']+1)%9] = 3
    bets[(q['button']+2)%9] = 6
    folded, acted = set(), set()
    target = 6
    def pending():
        players = [s for s in range(9) if s not in folded and bets[s]<left[s]]
        return {s for s in players if bets[s]<target or (len(players)>1 and s not in acted)}
    for s,move in q['actions']:
        turns = pending()
        if not turns:
            break
        check(s in turns,'preflop order')
        acted.add(s)
        if move=='f':
            folded.add(s)
        else:
            if move[0]=='r':
                target = int(move[1:])
            bets[s] = min(left[s],target)
    check(not pending() and len(folded)<=7,'incomplete preflop')
    return 0 if hero in folded else 9-len(folded)


def verify_routes(label,b,seed,ledger,meta):
    routes = [dict(before=0,new=0,old=0,after=0) for _ in range(8)]
    switches = {'Abrupt':{0,2,4,6},'Gradual':{0,2,4,6},'Return':{1,3,5,7},'Stable':set()}
    for t,h in enumerate(ledger,1):
        for seat,_ in h['request']['actions']:
            offset = (seat-b-3)%9
            if offset==8:
                continue
            member = (offset+b)%8
            if member not in switches[label]:
                continue
            stage = 'before' if t<=200 else 'new'
            if label=='Return' and t>350:
                stage = 'after'
            elif label=='Gradual' and 200<t<320:
                address = compact(['guard-style',seed,b,member,t]).encode()
                u = int(sha256(address).hexdigest()[:13],16)/2**52
                if u>=(t-200)/120:
                    stage = 'old'
            routes[member][stage] += 1
    check(routes==meta['routed'],'opponent route mismatch')


def divergence(p,hero,out):
    """Only the first difference follows a common history and common stacks."""
    a,b = (p['results'][k][0]['ledger'] for k in ('active','v4'))
    for i,(left,right) in enumerate(zip(a,b)):
        u,v = left['request'],right['request']
        check(u['stack']==v['stack'],'stacks differ at common history')
        if u['actions']==v['actions']:
            check(left['net']==right['net'] and left['fee']==right['fee'],'same actions differ')
            continue
        j = 0
        for (s,x),(t,y) in zip(u['actions'],v['actions']):
            check(s==t,'seat mismatch before first change')
            if x!=y:
                check(s==hero,'opponent moved first')
                l,r = left['turns'][j],right['turns'][j]
                check(l['street']==r['street']!='pre' and l['live']==r['live']>=3 and
                      l['action']==x and r['action']==y,'V4 changed before multiway spot')
                out['distinct'] += 1
                out['sharedHands'] += i
                for k in (l['street'],'live'+str(l['live']),x[0]+'_'+y[0]):
                    out['first'][k] += 1
                return
            j += s==hero
        raise ValueError('action length mismatch')
    out['same'] += 1
    out['sharedHands'] += len(a)


def check_guard(ledger,trace,stages,totals):
    observed = Counter()
    for i,h in enumerate(ledger):
        key = 'before' if i<200 else 'early' if i<250 else 'mid' if i<350 else 'late'
        observed[key] += len(h['turns'])
        observed['multi'] += sum(t['street']!='pre' and t['live']>=3 for t in h['turns'])
    for k,row in stages.items():
        check(observed[k]==row['decisions'] and
              0<=row['moved']<=row['accepted']<=row['attempted']<=row['decisions'] and
              0<=row['errors']<=row['attempted'],'candidate stage mismatch')
        totals[k].update(row)
    for key in FIELDS:
        v = sum(row[key] for k,row in stages.items() if k!='multi')
        check(math.isclose(v,trace[key],abs_tol=1e-8),'guard totals')
        # Before a multiway flop or in heads up pots the guard cannot run.
        if key!='decisions':
            check(math.isclose(v,stages['multi'][key],abs_tol=1e-8),'guard outside multiway decision')


def locked_source(folder,index):
    raw = (folder/f'block-{index}.json').read_bytes().strip()
    head, sep, payload = raw.partition(b',"data":')
    check(sep and payload.endswith(b'}'),'incomplete control block')
    digest = sha256(payload[:-1]).hexdigest()
    check(head==b'{"hash":"'+digest.encode()+b'"','bad control block')
    return digest,json.loads(payload[:-1])


def check_series(totals,counts,metric,hands,main=False):
    for arm in ARMS:
        amounts = totals[arm]
        check(len(amounts)==40,'missing blocks')
        compare(dict(chips=sum(amounts),included=counts[arm],hands=40*hands,
                     bb100=sum(amounts)*100/(6*40*hands)),metric['arms'][arm],arm)
        if arm!='active':
            d = [x-y for x,y in zip(amounts,totals['active'])]
            r = metric['delta'][arm]
            protect = main and arm=='v4'
            check(('simultaneous95' in r)==protect,'incorrect simultaneous family')
            compare(paired(d,hands,protect),r,arm+' contrasts')


def speed_contrast(rows,n):
    """Within-block difference-in-differences, on the same 200-hand history
    within each arm. This is descriptive and does not change the two tests.
    Positive values mean a larger advantage under gradual than abrupt change.
    """
    result = {}
    for arm in ARMS[1:]:
        a,g = rows
        columns = [g[arm],g['active'],a[arm],a['active']]
        check(all(len(x)==40 for x in columns),'incomplete speed comparison')
        differences = [(x-y)-(u-v) for x,y,u,v in zip(*columns)]
        result[arm] = paired(differences,n)
    return result


def audit(folder):
    c, saved = manifest(folder)
    check(c['lineups']==PANELS and list(c['arms'])==ARMS and c['blocks']==40 and
          c['depth_bb']==100 and c['balance']=='carry' and c['room_ids']==[0] and
          c['seed']==78113473 and c['phase']=='holdout' and c['history']=='ledger' and
          c['switch_at']==200 and c['hands']==500 and c['rotations']==1 and
          c['baseline']=='active' and c['budget_ms']==2400,'wrong protocol')
    prior, used = earlier()
    previous = len(used)
    control = folder/'controls'
    control_plan = sha256((control/'plan.json').read_bytes().strip()).hexdigest()
    check(control_plan==saved['controlsPlan'],'control plan changed')
    scores, sources = saved['scores'], []
    cells, times = defaultdict(lambda:defaultdict(list)), defaultdict(list)
    counts, guard_totals = defaultdict(Counter), Counter()
    # Include the Stable panel only in all-hand, multiway and stable metrics.
    groups = {k:PANELS if k in ('all','multi') else ['Stable'] if k=='stable'
              else PANELS[:3] for k in WINDOWS}
    stages = {l:defaultdict(Counter) for l in PANELS}
    first = {l:dict(distinct=0,same=0,sharedHands=0,first=Counter()) for l in PANELS}
    verified, prefix = 0, 0
    for b,panels,deals,cards in blocks(folder,c,saved,used):
        hero = (b+2)%9
        digest,baseline = locked_source(control,b)
        sources.append(digest)
        check(baseline['index']==b and baseline['plan']==control_plan,'control metadata')
        pooled = defaultdict(Counter)
        for j,p in enumerate(panels):
            label = p['label']
            source = baseline['panels'][j]
            check((label,p['roster'])==(source['label'],source['roster']),'control panel')
            divergence(p,hero,first[label])
            for arm in ARMS:
                row = p['results'][arm][0]
                if arm!='v4':
                    check(source['results'][arm][0]==row,'different cached control')
                ledger = row['ledger']
                if label=='Gradual':
                    abrupt = panels[0]['results'][arm][0]['ledger']
                    check(abrupt[:200]==ledger[:200] and
                          abrupt[200]['request']['stack']==ledger[200]['request']['stack'],
                          'unmatched starting paths')
                    prefix += 200
                net = session(row,p,c,b%9,deals,cards)
                verified += len(net)
                meta = row['stats']['adapters'][str(hero)]
                verify_routes(label,b,c['seed'],ledger,meta)
                live = [flop_live(h['request'],hero) for h in ledger]
                check(live==meta['flopLive'],'multiway flop disagreement')
                acts = [any(t['street']!='pre' and t['live']>=3 for t in h['turns']) for h in ledger]
                check(all(not acts[i] or live[i]>=3 for i in range(500)),'impossible multiway decision')
                for k,(lo,hi) in WINDOWS.items():
                    if label not in groups[k]:
                        continue
                    idx = range(lo,hi)
                    if k in ('multi','postMulti'):
                        idx = [i for i in idx if live[i]>=3]
                        for i in idx:
                            for part in (PARTS[int(live[i]>3)],PARTS[2+int(not acts[i])]):
                                pooled[k,part][arm] += net[i]
                                counts[k,part][arm] += 1
                    chips = sum(net[i] for i in idx)
                    pooled[k][arm] += chips
                    counts[k][arm] += len(idx)
                    if k!='stable':
                        cells[label,k][arm].append(chips)
                        counts[label,k][arm] += len(idx)
                turns = [t for h in ledger for t in h['turns']]
                check(len(turns)==len(row['times']),'timing alignment')
                times['timing',arm].extend(row['times'])
                if label!='Stable':
                    skip = sum(len(h['turns']) for h in ledger[:200])
                    times['postTiming',arm].extend(row['times'][skip:])
                times['multiTiming',arm].extend(dt for t,dt in zip(turns,row['times'])
                                               if t['street']!='pre' and t['live']>=3)
                if arm=='v4':
                    check_guard(ledger,meta['trace'],meta['stages'],stages[label])
                    guard_totals.update(meta['trace'])
                else:
                    check(not meta['trace']['attempted'],'control used guard')
        for k in WINDOWS:
            for arm in ARMS:
                cells[k][arm].append(pooled[k][arm])
                if k in ('multi','postMulti'):
                    for part in PARTS:
                        cells[k,part][arm].append(pooled[k,part][arm])
                    for x,y in (PARTS[:2],PARTS[2:]):
                        check(pooled[k,x][arm]+pooled[k,y][arm]==pooled[k][arm],'partition mismatch')
    control_hash = sha256(compact(sources).encode()).hexdigest()
    check(control_hash==saved['controlsHash'],'source set mismatch')
    check(verified==saved['verified']==240000 and len(used)-previous==20000 and
          prefix==24000,'ledger size mismatch')
    paired_checks, panel_checks = 0,0
    contributions = {}
    for k,(lo,hi) in WINDOWS.items():
        n = len(groups[k])*(hi-lo)
        target = scores[k] if k in scores else scores['windows'][k]
        check_series(cells[k],counts[k],target,n,k in ('multi','post'))
        paired_checks += 2
        if k!='stable':
            for label in groups[k]:
                s = scores['panels'][label]
                target = s[k] if k in s else s['windows'][k]
                check_series(cells[label,k],counts[label,k],target,hi-lo)
                panel_checks += 2
        if k in ('multi','postMulti'):
            contributions[k] = {}
            for part in PARTS:
                out = contributions[k][part] = dict(arms={},delta={})
                by_arm = cells[k,part]
                for arm,values in by_arm.items():
                    out['arms'][arm] = dict(chips=sum(values),count=counts[k,part][arm],
                                            bb100=sum(values)*100/(6*40*n))
                    if arm!='active':
                        out['delta'][arm] = paired([x-y for x,y in zip(values,by_arm['active'])],n)
    for (k,arm),ts in times.items():
        compare(latency(ts,c['budget_ms']),scores[k][arm],k+' '+arm)
    speed = {}
    for k in ('post','postMulti','early','mid','late'):
        lo,hi = WINDOWS[k]
        speed[k] = speed_contrast([cells['Abrupt',k],cells['Gradual',k]],hi-lo)
        for arm in ARMS[1:]:
            def deltas(label):
                s = scores['panels'][label]
                return (s[k] if k in s else s['windows'][k])['delta'][arm]['diffs']
            # JS serializes exact zero and whole-valued rates as integers,
            # while paired() uses floating-point BB/100 for every block.
            compare([float(x-y) for x,y in zip(deltas('Gradual'),deltas('Abrupt'))],
                    speed[k][arm]['diffs'],'paired change-speed effect')
    for label in PANELS:
        compare(first[label],saved['guard'][label],label+' first')
        compare(dict(stages[label]),saved['guard'][label]['stages'],label+' stages')
        check(first[label]['distinct']+first[label]['same']==40,'first disagreement check')
    compare(guard_totals,scores['timing']['v4']['trace'],'V4 totals')
    return dict(planHash=saved['planHash'],controlsHash=control_hash,verified=verified,
                pairedChecks=paired_checks,panelChecks=panel_checks,matchedPrefixHands=prefix,
                deals=len(used)-previous,prior=prior,overlap=0,firstChange=first,
                contributions=contributions,speed=speed)


def pilot(folder):
    """Smoke exercise without opening any held-out records."""
    c = json.loads((folder/'plan.json').read_bytes())['config']
    check(c['phase']=='pilot' and c['hands']==25 and c['seed']==78113401,'not a pilot')
    _,block = locked_source(folder,0)
    domain = compact(['wpk9.v1','pilot',0])
    deals = [deck(c['seed'],domain,h+1) for h in range(25)]
    cards = sha256(''.join(deals).encode()).hexdigest()
    for p in block['panels']:
        out = dict(distinct=0,same=0,sharedHands=0,first=Counter())
        divergence(p,2,out)
        for arm in ARMS:
            row = p['results'][arm][0]
            meta = row['stats']['adapters']['2']
            session(row,p,c,0,deals,cards)
            verify_routes(p['label'],0,c['seed'],row['ledger'],meta)
            check([flop_live(h['request'],2) for h in row['ledger']]==meta['flopLive'],'flop mask')
            if arm=='v4':
                check_guard(row['ledger'],meta['trace'],meta['stages'],defaultdict(Counter))
    check(abs(cutoff(39)-2.331)<.01,'two-test critical value')
    abrupt = {'active':[3]*40,'v2':[6]*40,'v4':[9]*40}
    gradual = {'active':[6]*40,'v2':[6]*40,'v4':[18]*40}
    speed = speed_contrast([abrupt,gradual],100)
    check(speed['v4']['mean']==1 and speed['v2']['mean']==-.5,'speed sign or normalization')
    print('PASS independent guard pilot, key paths and simultaneous threshold')


if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('name')
    parser.add_argument('--pilot',action='store_true')
    args = parser.parse_args()
    check(Path(args.name).name==args.name and args.name not in ('','.','..'),'bad trial name')
    if args.pilot:
        pilot(BASE/args.name)
    else:
        print(compact(audit(BASE/args.name)))
