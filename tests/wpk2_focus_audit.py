"""Independent Python replay of Focus V6 deal blocks, routes and inference.

Use python3 -B tests/wpk2_focus_audit.py FocusExam1 > .local/wpk2/FocusExam1/audit.json
after the native trial closes. No policy is run and no raw cards are exported.
The native referee checks legal actions, showdown hands and side pots.
"""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
from wpk2_recalibrated_audit import BASE, check, compact, deck, manifest, blocks, session, compare
from wpk2_context_audit import latency
from wpk2_guard_audit import PANELS, WINDOWS, PARTS, paired, cutoff, flop_live, locked_source
from wpk2_response_audit import previous_deals as previous_response, check_stages

ARMS = ['active','v5','v6']
MEMBERS = {'Abrupt':{0,2,4,6},'Gradual':{0,2,4,6},'Return':{1,3,5,7},'Stable':set()}
RELATIVE = dict(first50=(0,50),next200=(50,250))
N = 24


def previous_deals():
    prior,seen = previous_response()
    # Count only the distinct physical deals of each pilot and held-out stream.
    for label in ['ResponseExam1','FocusSmoke1']:
        c = json.loads((BASE/label/'plan.json').read_bytes())['config']
        n = len(seen)
        for b in range(c['blocks']):
            domain = compact(['wpk9.v1',c['phase'],b])
            seen.update(deck(c['seed'],domain,t+1) for t in range(c['hands']))
        prior[label] = len(seen)-n
        check(prior[label]==c['blocks']*c['hands'],'old deal overlap')
    return prior,seen


def onset(b,member):
    return 201 + (7*b+13*member)%41


def aligned(b,label,arm,net,live,pooled):
    """Time zero is the first scheduled change, even without a decision.

    Keep the denominator fixed across arms. A preflop hero fold, no flop,
    or a flop with fewer than three live players contributes zero to multi.
    """
    start = min(onset(b,i) for i in MEMBERS[label])-1
    for k,(lo,hi) in RELATIVE.items():
        check(start+hi<=len(net),'truncated aligned window')
        idx = range(start+lo,start+hi)
        pooled[k][arm] += sum(net[i] for i in idx)
        pooled[k+'Multi'][arm] += sum(net[i] for i in idx if live[i]>=3)


def verify_routes(label,b,seed,ledger,meta):
    routes = [dict(before=0,new=0,old=0,rest=0,repeat=0,after=0) for _ in range(8)]
    for t,h in enumerate(ledger,1):
        for seat,_ in h['request']['actions']:
            offset = (seat-b-3)%9
            if offset==8:
                continue
            member = (offset+b)%8
            if member not in MEMBERS[label]:
                continue
            age = t-onset(b,member)
            stage = 'before' if age<0 else 'new'
            if label=='Return' and age>=0:
                stage = 'new' if age<75 else 'rest' if age<135 else 'repeat' if age<200 else 'after'
            elif label=='Gradual' and 0<=age<119:
                address = compact(['focus-style',seed,b,member,t]).encode()
                u = int(sha256(address).hexdigest()[:13],16)/2**52
                if u>=(age+1)/120:
                    stage = 'old'
            routes[member][stage] += 1
    check(routes==meta['routed'],'opponent route mismatch')


def divergence(p,hero,out,left_arm='active',right_arm='v6'):
    """Only the first difference follows a common history and common stacks."""
    a,b = (p['results'][k][0]['ledger'] for k in (left_arm,right_arm))
    meta = p['results'][right_arm][0]['stats']['adapters'][str(hero)]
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
                check(l['street']==r['street'] and l['live']==r['live']>=2 and
                      l['action']==x and r['action']==y,'policy changed outside an aligned decision')
                if left_arm=='active':
                    # On the common prefix both policies share the same base.
                    # The trace must log an actual action change in this period.
                    period = 'before' if i<200 else 'early' if i<250 else 'mid' if i<350 else 'late'
                    street = 'pre' if l['street']=='pre' else 'post'
                    check(meta['stages'][period]['moved']>0 and meta['stages'][street]['moved']>0,
                          'unlogged first action change')
                out['distinct'] += 1
                out['sharedHands'] += i
                for k in (l['street'],'live'+str(l['live']),x[0]+'_'+y[0]):
                    out['first'][k] += 1
                return
            j += s==hero
        raise ValueError('action length mismatch')
    if left_arm=='active':
        check(meta['trace']['moved']==0,'movement reported on identical paths')
    out['same'] += 1
    out['sharedHands'] += len(a)


def verify_stages(arm,ledger,meta,totals):
    stages,trace = meta['stages'],meta['trace']
    check_stages(ledger,trace,stages,totals)
    # V5 does not emit this field. The runner leaves that counter at zero.
    for row in [trace,*stages.values()]:
        check(type(row['priced']) is int and (row['accepted']<=row['priced']<=row['attempted']
              if arm=='v6' else row['priced']==0),'bad price counter')
    for group in [('pre','post'),('before','early','mid','late')]:
        check(sum(stages[k]['priced'] for k in group)==trace['priced'],'bad price total')


def check_series(totals,counts,metric,hands,main=False):
    for arm in ARMS:
        amounts = totals[arm]
        check(len(amounts)==N,'missing blocks')
        compare(dict(chips=sum(amounts),included=counts[arm],hands=N*hands,
                     bb100=sum(amounts)*100/(6*N*hands)),metric['arms'][arm],arm)
        if arm!='active':
            d = [x-y for x,y in zip(amounts,totals['active'])]
            r = metric['delta'][arm]
            protect = main and arm=='v6'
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
        check(all(len(x)==N for x in columns),'incomplete speed comparison')
        differences = [(x-y)-(u-v) for x,y,u,v in zip(*columns)]
        result[arm] = paired(differences,n)
    return result


def audit(folder):
    c, saved = manifest(folder)
    check(c['lineups']==PANELS and list(c['arms'])==ARMS and c['blocks']==N and
          c['depth_bb']==100 and c['balance']=='carry' and c['room_ids']==[0] and
          c['seed']==92748163 and c['phase']=='holdout' and c['history']=='ledger' and
          c['switch_at']==200 and c['hands']==500 and c['rotations']==1 and
          c['baseline']=='active' and c['budget_ms']==2400,'wrong protocol')
    prior, used = previous_deals()
    previous = len(used)
    control = folder/'controls'
    control_plan = sha256((control/'plan.json').read_bytes().strip()).hexdigest()
    check(control_plan==saved['controlsPlan'],'control plan changed')
    scores, sources = saved['scores'], []
    cells, times = defaultdict(lambda:defaultdict(list)), defaultdict(list)
    counts = defaultdict(Counter)
    totals = {arm:Counter() for arm in ARMS[1:]}
    # Include the Stable panel only in all-hand, multiway and stable metrics.
    groups = {k:PANELS if k in ('all','multi') else ['Stable'] if k=='stable'
              else PANELS[:3] for k in WINDOWS}
    stages = {arm:{l:defaultdict(Counter) for l in PANELS} for arm in ARMS[1:]}
    def blank():
        return {l:dict(distinct=0,same=0,sharedHands=0,first=Counter()) for l in PANELS}
    first,response,direct = blank(),blank(),blank()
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
            divergence(p,hero,response[label],'active','v5')
            divergence(p,hero,direct[label],'v5','v6')
            for arm in ARMS:
                row = p['results'][arm][0]
                if arm!='v6':
                    check(source['results'][arm][0]==row,'different cached control')
                ledger = row['ledger']
                if label=='Gradual':
                    abrupt = panels[0]['results'][arm][0]['ledger']
                    start = min(onset(b,m) for m in MEMBERS[label])-1
                    check(abrupt[:start]==ledger[:start] and
                          abrupt[start]['request']['stack']==ledger[start]['request']['stack'],
                          'unmatched starting paths')
                    # Count just the fixed 200-hand window, shared by all blocks.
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
                    aligned(b,label,arm,net,live,pooled)
                    skip = sum(len(h['turns']) for h in ledger[:200])
                    times['postTiming',arm].extend(row['times'][skip:])
                times['multiTiming',arm].extend(dt for t,dt in zip(turns,row['times'])
                                               if t['street']!='pre' and t['live']>=3)
                if arm!='active':
                    verify_stages(arm,ledger,meta,stages[arm][label])
                    totals[arm].update(meta['trace'])
                else:
                    check(not meta['trace']['attempted'],'control used guard')
        for k in RELATIVE:
            for arm in ARMS:
                for name in (k,k+'Multi'):
                    cells[name][arm].append(pooled[name][arm])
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
    check(verified==saved['verified']==144000 and len(used)-previous==12000 and
          prefix==14400,'ledger size mismatch')
    paired_checks, panel_checks = 0,0
    contributions,direct_scores,relative = {},{},{}
    for k,(lo,hi) in RELATIVE.items():
        for key in (k,k+'Multi'):
            relative[key] = {}
            for arm in ARMS[1:]:
                delta = [x-y for x,y in zip(cells[key][arm],cells[key]['active'])]
                check(len(delta)==N,'missing aligned pairs')
                relative[key][arm] = paired(delta,3*(hi-lo))
    for k,(lo,hi) in WINDOWS.items():
        n = len(groups[k])*(hi-lo)
        target = scores[k] if k in scores else scores['windows'][k]
        check_series(cells[k],counts[k],target,n,k in ('multi','post'))
        direct_scores[k] = paired([x-y for x,y in zip(cells[k]['v6'],cells[k]['v5'])],n)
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
                                            bb100=sum(values)*100/(6*N*n))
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
    for arm,key,events in [('v5','response',response),('v6','focus',first)]:
        for label in PANELS:
            compare(events[label],saved[key][label],label+' first')
            compare(dict(stages[arm][label]),saved[key][label]['stages'],label+' stages')
            check(events[label]['distinct']+events[label]['same']==N,'first disagreement check')
        compare(totals[arm],scores['timing'][arm]['trace'],arm+' totals')
    for label in PANELS:
        check(direct[label]['distinct']+direct[label]['same']==N,'direct disagreements')
    return dict(planHash=saved['planHash'],controlsHash=control_hash,verified=verified,
                pairedChecks=paired_checks,panelChecks=panel_checks,matchedPrefixHands=prefix,
                deals=len(used)-previous,prior=prior,overlap=0,firstChange=first,
                responseChange=response,firstVsV5=direct,v6MinusV5=direct_scores,
                contributions=contributions,speed=speed,relative=relative)


def pilot(folder):
    """Smoke exercise without opening any held-out records."""
    c = json.loads((folder/'plan.json').read_bytes())['config']
    check(c['phase']=='pilot' and c['hands']==25 and c['seed']==92748103,'not a pilot')
    _,block = locked_source(folder,0)
    domain = compact(['wpk9.v1','pilot',0])
    deals = [deck(c['seed'],domain,h+1) for h in range(25)]
    cards = sha256(''.join(deals).encode()).hexdigest()
    for p in block['panels']:
        for left,right in [('active','v5'),('active','v6'),('v5','v6')]:
            out = dict(distinct=0,same=0,sharedHands=0,first=Counter())
            divergence(p,2,out,left,right)
        for arm in ARMS:
            row = p['results'][arm][0]
            meta = row['stats']['adapters']['2']
            session(row,p,c,0,deals,cards)
            verify_routes(p['label'],0,c['seed'],row['ledger'],meta)
            check([flop_live(h['request'],2) for h in row['ledger']]==meta['flopLive'],'flop mask')
            if arm!='active':
                verify_stages(arm,row['ledger'],meta,defaultdict(Counter))
    check(2.39<cutoff(23)<2.41,'two-test critical value')
    abrupt = {'active':[3]*N,'v5':[9]*N,'v6':[12]*N}
    gradual = {'active':[6]*N,'v5':[18]*N,'v6':[24]*N}
    speed = speed_contrast([abrupt,gradual],100)
    check(speed['v5']['mean']==1,'speed sign or normalization')
    # Probe both edges of each relative interval including the earliest
    # scheduled hand across all changing players, independently of actions.
    for b in range(N):
        for label in PANELS[:3]:
            start = min(onset(b,m) for m in MEMBERS[label])-1
            chips,live = [0]*500,[0]*500
            for off,value in [(-1,90),(0,1),(49,2),(50,4),(249,8),(250,100)]:
                chips[start+off] = value
                live[start+off] = 3 if off in (49,50) else 2
            pooled = defaultdict(Counter)
            aligned(b,label,'v6',chips,live,pooled)
            check([pooled[k]['v6'] for k in ('first50','first50Multi','next200','next200Multi')]
                  == [3,2,12,4],'aligned window edges')
    print('PASS independent focus pilot, scheduled windows and simultaneous threshold')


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
