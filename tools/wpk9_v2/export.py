"""Make and re-test an allow-listed, local-only copy of the tested engine."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import stat
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[2]
V = 'versions/wpk9-v2/'
ENTRY = 'tools/wpk9_v2/engine.mjs'
WORKER = 'build/wpk2e'
SEQUENCE = 'tools/wpk9_session/cli.mjs'
COMBINED = 'tools/wpk9_combined/cli.mjs'
ADAPTIVE = 'build/wpk2_combined'
FUSION = 'tools/wpk9_fusion/runtime.mjs'
BALANCE = 'tools/wpk9_balance/play.mjs'
EXECUTABLES = (WORKER,ADAPTIVE,'build/wpk2_memory','build/wpk2_fusion','build/wpk2_balance','build/wpk2_adaptive',
               'build/wpk2_history','build/wpk2_public','build/wpk2_referee','build/wpk2_hybrid','build/wpk2_recalibrated',
               'build/wpk2_retry_fusion','build/wpk2_recall','build/wpk2_envelope','build/wpk2_offline',
               'build/wpk2_context','build/wpk2_guard4','build/wpk2_focus','WPK9.command')
NAME = 'WPK9-v2'
CONTEXT_NOTE = (
    '\n\n## 局面预测研究桌\n\n换桌时在房规 0 可选 V1 局面先验、V2 动态修正、V3 多人推演。'
    '三种模式都在本机运行，换桌时清空个人画像。\n\n'
    '共享预测表由 Juho Kim 整理的 [HandHQ 牌谱](https://doi.org/10.5281/zenodo.24632964) '
    '经筛选、重放与分类汇总生成，数据许可为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。\n'
)


def need(ok, msg):
    if not ok:
        raise ValueError(msg)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inventory(preview, sessions=False):
    release = json.loads((ROOT/V/'release.json').read_bytes())
    protocol = json.loads((ROOT/V/'evidence/protocol.json').read_bytes())
    need(platform.system() == 'Darwin' and platform.machine() == 'arm64', 'expected Apple Silicon')
    need([r['id'] for r in release['rooms']] == list(range(6)), 'missing room')
    need([v['binary'] for v in protocol['tests'].values()] == [digest((ROOT/WORKER).read_bytes())]*7,
         'this target packages the measured executable only')
    paths = [ENTRY, WORKER, 'tools/wepoker9_worker.mjs', V+'examples/public.jsonl',
             'build/wpk2_referee','WPK9.command']
    paths.extend('tools/wpk9_play/'+name for name in
                 ['server.mjs','match.mjs','notebook.mjs','population.mjs','lineup.mjs','contenders.mjs','defaults.mjs',
                  'selection.mjs','graduation.mjs','index.html','style.css','app.mjs'])
    paths.extend(['tools/wpk9_pool/controller.mjs','tools/wpk9_generations/seat.mjs',
                  'tools/wpk9_recall/controller.mjs','tools/wpk9_envelope/controller.mjs',
                  'tools/wpk9_selector/reader.mjs','tools/wpk9_selector/controller.mjs'])
    paths.extend(['tools/wepoker9_roster.mjs','tools/wpk9_bayes/controller.mjs',
                  'tools/wpk9_bayes/model.mjs','tools/wpk9_bayes/events.mjs'])
    paths.extend(['build/wpk2_adaptive','tools/wpk9_bayes/adaptive.mjs',
                  'tools/wpk9_bayes/adaptive_controller.mjs','tools/wpk9_bayes/adaptive_priors.json'])
    paths.extend(['build/wpk2_hybrid','tools/wpk9_hybrid/controller.mjs',
                  'tools/wpk9_hybrid/belief.mjs','tools/wpk9_hybrid/selection.json'])
    paths.extend(['build/wpk2_context','tools/wpk9_context/controller.mjs',
                  'tools/wpk9_context/fit.json','tools/wpk9_context/predict.mjs'])
    paths.append('build/wpk2_guard4')
    paths.extend('tools/wpk9_guard/'+f for f in ['controller.mjs','drift.mjs','edge.mjs','guard.json'])
    paths.append('build/wpk2_focus')
    paths.extend('tools/wpk9_response/'+f for f in ['controller.mjs','model.json'])
    paths.extend('tools/wpk9_focus/'+f for f in ['controller.mjs','model.json','practice.mjs','tail.mjs'])
    paths.extend('tools/wpk9_selective/'+f for f in ['controller.mjs','model.json','practice.mjs','layers.mjs'])
    paths.append('build/wpk2_recalibrated')
    paths.extend('tools/wpk9_recalibrated/'+f for f in
                 ['controller.mjs','book.mjs','filter.mjs','fit.json','selection.json','mixture.mjs'])
    paths.append('build/wpk2_offline')
    paths.extend('tools/wpk9_offline/'+f for f in
                 ['controller.mjs','service.mjs','train.mjs','learn_worker.mjs'])
    # The practice lineup imports this runtime even if the default is static.
    # Never collect a database, fitted snapshot or history by walking a folder.
    paths.extend('tools/wpk9_full/'+f for f in
                 ['archive.mjs','model.mjs','controller.mjs','service.mjs','worker.mjs'])
    if not preview or (ROOT/V/'pool/selected.json').is_file():
        paths.extend(['tools/wpk9_selector/play.mjs',V+'selector/weights.json',V+'examples/selector.jsonl'])
        subprocess.run(['node','tools/wpk9_selector/fit.mjs','verify'],cwd=ROOT,check=True)
        paths.extend(['tools/wpk9_pool/play.mjs','build/wpk2_retry_fusion',V+'sparring/counter.json'])
        paths.extend(['tools/wpk9_recall/play.mjs','build/wpk2_recall',
                      V+'recall/calibrated.wpm',V+'recall/revised.json'])
        subprocess.run(['node', 'tools/wpk9_recall/retest.mjs', 'verify'], cwd=ROOT, check=True)
        paths.extend(['tools/wpk9_envelope/play.mjs','build/wpk2_envelope',V+'envelope/plan.json'])
        subprocess.run(['node','tools/wpk9_envelope/study.mjs','verify','development'],cwd=ROOT,check=True)
        safe=json.loads((ROOT/V/'envelope/development.json').read_bytes())['binary']
        need(all(digest((ROOT/k).read_bytes())==h for k,h in safe.items()),'river assessment binary changed')
        paths.extend(V+'pool/'+k for k in ['selected.json','design.json','snapshots.json',
                                          'first.wph','second.wph','both2.wpk'])
        candidate=json.loads((ROOT/V/'pool/screen.json').read_bytes())
        need(all(digest((ROOT/'build'/k).read_bytes())==v for k,v in candidate['inputs']['binary'].items()),
             'population binary mismatch')
        subprocess.run(['node', 'tools/wpk9_pool/trial.mjs', 'verify', 'screen'], cwd=ROOT, check=True)
    paths.extend([FUSION,'tools/wpk9_fusion/controller.mjs','build/wpk2_memory','build/wpk2_fusion',
                  'tools/wpk9_session/cli.mjs',V+'examples/session.jsonl'])
    paths.extend([BALANCE,'tools/wpk9_balance/controller.mjs','build/wpk2_balance',V+'examples/balance.jsonl'])
    defense=json.loads((ROOT/V/'balance/plan.json').read_bytes())['inputs']
    need(all(digest((ROOT/k).read_bytes())==h for k,h in defense['binary'].items()) and
         digest((ROOT/'tools/wpk9_balance/controller.mjs').read_bytes())==
         defense['source']['tools/wpk9_balance/controller.mjs'],'changed river defense')
    fusion=json.loads((ROOT/V/'fusion/pilot.plan.json').read_bytes())
    need(all(digest((ROOT/k).read_bytes())==h for k,h in fusion['inputs']['binary'].items()),
         'changed mixture or observation engine')
    roster=json.loads((ROOT/V/'round/plan.json').read_bytes())
    measured=['models/t7pd.wpk','history/history.wph','table/table.wpt','table/paired.json',
              'joint/history.wph','joint/joint.wpk','joint/fit.json','session/policy.json',
              'models/t7px.wpk','sparring/deep.wpk','sparring/both.wpk']
    need(roster['settings']['format']=='mixed-cash-v1' and
         roster['sources']['networks']=={k:digest((ROOT/V/k).read_bytes()) for k in measured},
         'same-table policy hashes changed')
    paths.extend([V+'round/plan.json','tools/wpk9_joint/agent.mjs',*(V+k for k in measured)])
    paths.extend([ADAPTIVE,'tools/wpk9_combined/controller.mjs',
                  'tools/wpk9_session/controller.mjs','tools/wepoker9_stats.mjs',
                  'build/wpk2_public',V+'history/history.wph',V+'session/policy.json'])
    # The fusion host imports the sequential CLI, so keep that CLI usable
    # in the minimal archive too, even before any final scores exist.
    if sessions or not preview or SEQUENCE in paths:
        p = json.loads((ROOT/V/'session/protocol.json').read_bytes())
        for f in [WORKER,'build/wpk2_history']:
            need(digest((ROOT/f).read_bytes())==p['executables'][f],'session engine changed')
        need(digest((ROOT/V/'history/history.wph').read_bytes())==p['policy']['history'] and
             p['policy']==json.loads((ROOT/V/'session/policy.json').read_bytes()),'changed observation layer')
        paths.extend([SEQUENCE,'tools/wpk9_session/controller.mjs','tools/wepoker9_stats.mjs',
                      'build/wpk2_public','build/wpk2_history', V+'examples/session.jsonl',
                      V+'history/history.wph',V+'session/policy.json'])
    if preview:
        for f in ['combined/policy.json','fusion/protocol.json']:
            if (ROOT/V/f).is_file():
                paths.append(V+f)
    if not preview:
        paths.extend(['reports/wpk9-v2.html','reports/wpk9-v2-hands.html','reports/wpk9-v2-session.html',
                      'reports/wpk9-v2-round.html','reports/wpk9-v2-fusion.html','reports/wpk9-v2-pool.html',
                      'reports/wpk9-v2-finalist.html','reports/wpk9-v2-recall.html','reports/wpk9-v2.csv'])
        subprocess.run(['node', 'tools/wpk9_pool/trial.mjs', 'verify', 'exam'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_recall/trial.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_recall/trace.mjs', 'replay'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_envelope/study.mjs', 'verify', 'holdout'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_envelope/trial.mjs', 'verify'], cwd=ROOT, check=True)
        active=json.loads((ROOT/V/'envelope/match.json').read_bytes())['inputs']['binary']
        need(all(digest((ROOT/k).read_bytes())==h for k,h in active.items()),'stress test binary changed')
        paths.append('reports/wpk9-v2-envelope.html')
        subprocess.run(['node','tools/wpk9_selector/trial.mjs','verify'],cwd=ROOT,check=True)
        active=json.loads((ROOT/V/'selector/match.json').read_bytes())['inputs']['binary']
        need(all(digest((ROOT/k).read_bytes())==h for k,h in active.items()),'selector worker changed')
        paths.append('reports/wpk9-v2-selector.html')
        temporal=json.loads((ROOT/V/'recall/duel.json').read_bytes())['inputs']['binary']
        need(all(digest((ROOT/k).read_bytes())==h for k,h in temporal.items()),'temporal binary changed')
        paths.extend([COMBINED,V+'combined/policy.json',V+'examples/combined.jsonl',
                      V+'config/practice.json',V+'practice.json',V+'fusion/design.json',
                      V+'fusion/protocol.json',V+'fusion/release.json',V+'finalist/release.json',
                      V+'finalist/design.json',V+'finalist/protocol.json'])
        candidate=json.loads((ROOT/V/'finalist/protocol.json').read_bytes())
        need(all(digest((ROOT/k).read_bytes())==h for k,h in candidate['binary'].items()),
             'finalist binary mismatch')
        spec=json.loads((ROOT/V/'combined/protocol.json').read_bytes())
        need(spec['binary']==digest((ROOT/ADAPTIVE).read_bytes()) and
             spec['policy']==json.loads((ROOT/V/'combined/policy.json').read_bytes()),
             'combined runtime changed')
        if spec['policy']['mode']=='full':
            paths.extend([V+'table/table.wpt',V+'table/paired.json'])
        subprocess.run(['node', 'tools/wpk9_v2/release.mjs', 'check'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_v2/checks.mjs', '--session'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_combined/trial.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_play/defaults.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_fusion/trial.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_fusion/release.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_finalist/trial.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_transfer/trial.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_generations/study.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_balance/measure.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_balance/trial.mjs', 'verify'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_round/study.mjs', 'verify'], cwd=ROOT, check=True)
    for r in release['rooms']:
        p = Path(r['file'])
        need(p.name == r['file'] and p.suffix == '.wpk' and r['engine'] == 'wpk2e',
             'unrecognized model path')
        path = V+'models/'+p.name
        need(digest((ROOT/path).read_bytes()) == r['sha256'] and all(
            protocol['tests'][k]['weights'] == r['sha256'] for k in r['experiments']), 'weight digest mismatch')
        if preview:
            r['status'] = 'research'
        paths.append(path)
    files = {name: (ROOT/name).read_bytes() for name in sorted(set(paths))}
    if COMBINED in files:
        states = {}
        for key in ('plain','heads'):
            bench = json.loads((ROOT/V/('combined/'+key+'.json')).read_bytes())
            states[key] = {k:bench[k] for k in ('decision','replayed','records')}
        files[V+'combined/status.json'] = (json.dumps(states,ensure_ascii=False,indent=2)+'\n').encode()
    if SEQUENCE in files and not preview:
        outcomes=json.loads((ROOT/V/'session/session.json').read_bytes())
        statement=outcomes['decision']['result']
        need(statement in ('pass','reject','insufficient'),'unknown session result')
        files[V+'session/status.json']=(json.dumps({
            'experiment':'session','result':statement,'checks':outcomes['decision']['checks'],
            'replayed':outcomes['replayed'],'records':outcomes['records']
        },ensure_ascii=False,indent=2)+'\n').encode()
    files[V+'release.json'] = (json.dumps(release, ensure_ascii=False, indent=2)+'\n').encode()
    preamble = '# 考试中使用的预览版\n\n本包未附成绩，全部房规按研究状态处理。\n\n' if preview else ''
    files['README.md'] = (preamble+(ROOT/'docs/wpk9-v2-offline.md').read_text()+CONTEXT_NOTE).encode()
    files['SHA256SUMS'] = ''.join(digest(data)+'  '+name+'\n' for name,data in sorted(files.items())).encode()
    return files


def checkpoint_files():
    """Export the two completed decision stages without claiming graduation."""
    files = inventory(True)
    need(not (ROOT/V/'finalist/release.json').exists(), 'use full export for a finished trial')
    checks = [
        'wpk9_v2/release.mjs check', 'wpk9_play/defaults.mjs verify',
        'wpk9_fusion/trial.mjs verify', 'wpk9_fusion/release.mjs verify',
        'wpk9_pool/trial.mjs verify exam', 'wpk9_combined/trial.mjs verify',
        'wpk9_finalist/trial.mjs verify versions/wpk9-v2/finalist normal',
        'wpk9_finalist/trial.mjs verify versions/wpk9-v2/finalist fusion',
        'wpk9_v2/summary.mjs reports/wpk9-v2.csv --available --check'
    ]
    for test in checks:
        subprocess.run(['node', *('tools/'+test).split()], cwd=ROOT, check=True)
    for name in ['release','config/practice','practice','fusion/design','fusion/protocol','fusion/release',
                 'finalist/protocol','finalist/design']:
        path = V+name+'.json'
        files[path] = (ROOT/path).read_bytes()
    candidate = json.loads(files[V+'finalist/protocol.json'])
    need(all(digest((ROOT/k).read_bytes())==h for k,h in candidate['binary'].items()),
         'wrong finalist binary')
    need(json.loads((ROOT/V/'finalist/fusion.json').read_bytes())['decision']['result']=='reject',
         'unexpected third round state')
    for name in ['.html','.md','.csv','-fusion.html','-pool.html','-round.html','-hands.html','-session.html']:
        path = 'reports/wpk9-v2'+name
        files[path] = (ROOT/path).read_bytes()
    for name in ['.md','-priors.json','-replay.json','-shift.json','-match.json']:
        path = 'reports/wpk9-bayes'+name
        files[path] = (ROOT/path).read_bytes()
    for name in ['.md','-eval.json','-match.json']:
        path = 'reports/wpk9-adaptive'+name
        files[path] = (ROOT/path).read_bytes()
    pilot = json.loads(files['reports/wpk9-adaptive-match.json'])
    need(pilot['eligibleForPromotion'] is False and
         pilot['policies']['adaptive'] == digest(files['build/wpk2_adaptive']) and
         all(digest(files[k]) == h for k,h in pilot['programs'].items() if k in files),
         'dynamic Bayesian study no longer matches the local engine')
    for suffix in ['.md','-match.json','-reaction.json','-matched.json','-windows.json','-runouts.json']:
        path = 'reports/wpk9-hybrid'+suffix
        files[path] = (ROOT/path).read_bytes()
    hybrid = json.loads(files['reports/wpk9-hybrid-match.json'])
    plan = hybrid['test']['plan']
    need(hybrid['decision']['eligibleForPromotion'] is False and
         plan['extension']['selection'] == json.loads(files['tools/wpk9_hybrid/selection.json']) and
         plan['inputs']['sources']['build/wpk2_hybrid'] == digest(files['build/wpk2_hybrid']) and
         all(digest(files[k]) == h for k,h in plan['extension']['code'].items() if k in files),
         'hybrid study no longer matches the local engine')
    for suffix in ['.md','-match.json','-analysis.json','-forecast.json','-ablation.json','-transfer.json','-online.json']:
        path = 'reports/wpk9-recalibrated'+suffix
        files[path] = (ROOT/path).read_bytes()
    # Include the sources referenced by the report for offline inspection.
    # Replaying studies still needs the full research workspace.
    for name in ['worker.cpp','fit.mjs','trial.mjs','transfer.mjs','mixture.mjs','online.mjs',
                 'online_trial.mjs','online_forecast.mjs','ablation.mjs','forecast.mjs','analysis.mjs']:
        path = 'tools/wpk9_recalibrated/'+name
        files[path] = (ROOT/path).read_bytes()
    followup = json.loads(files['reports/wpk9-recalibrated-online.json'])
    need(followup['trial']['verified'] == 81000 and
         followup['fresh']['mixture'] == digest(files['tools/wpk9_recalibrated/mixture.mjs']) and
         all(digest(files[k]) == h for k,h in followup['trial']['plan']['extension']['code'].items() if k in files),
         'online replication does not match the archived code')
    study = json.loads(files['reports/wpk9-recalibrated-match.json'])
    plan = study['test']['plan']
    need(study['decision']['eligibleForPromotion'] is False and
         plan['extension']['selection'] == json.loads(files['tools/wpk9_recalibrated/selection.json']) and
         plan['inputs']['sources']['build/wpk2_recalibrated'] == digest(files['build/wpk2_recalibrated']) and
         all(digest(files[k]) == h for k,h in plan['extension']['code'].items() if k in files),
         'calibrated policy differs from measured engine')
    for suffix in ['.md','-match.json','-forecast.json','-timing.json']:
        path = 'reports/wpk9-offline'+suffix
        files[path] = (ROOT/path).read_bytes()
    for name in ['worker.cpp','value.hpp','trial.mjs','bench.mjs','analysis.mjs']:
        path = 'tools/wpk9_offline/'+name
        files[path] = (ROOT/path).read_bytes()
    async_match = json.loads(files['reports/wpk9-offline-match.json'])
    plan = async_match['plan']
    need(async_match['verified'] == 135000 and async_match['eligibleForPromotion'] is False and
         plan['inputs']['sources']['build/wpk2_offline'] == digest(files['build/wpk2_offline']) and
         all(digest(files[k]) == h for k,h in plan['extension']['code'].items() if k in files),
         'offline learner differs from measured engine')
    for name in ['trial','dataset','bench','replay','report','stress']:
        path = 'tools/wpk9_full/'+name+'.mjs'
        files[path] = (ROOT/path).read_bytes()
    for suffix in ['.md','-timing.json','-match.json','-replay.json']:
        path = 'reports/wpk9-full'+suffix
        files[path] = (ROOT/path).read_bytes()
    full_match = json.loads(files['reports/wpk9-full-match.json'])
    full_timing = json.loads(files['reports/wpk9-full-timing.json'])
    full_replay = json.loads(files['reports/wpk9-full-replay.json'])
    design = full_match['design']
    stamp = full_match.get('plan')
    need(isinstance(stamp, str) and len(stamp) == 64 and all(c in '0123456789abcdef' for c in stamp)
         and full_match['verified'] == 43200 and full_match['eligibleForPromotion'] is False
         and full_match['audit']['planHash'] == stamp
         and design['extension']['seedHash'] == full_timing['timings']['11800']['seedHash']
         and full_replay['runs'][-1]['seedHash'] == design['extension']['seedHash']
         and full_replay['status']['trained'] == 118
         and design['inputs']['sources']['build/wpk2_offline'] == digest(files['build/wpk2_offline'])
         and all(digest(files[k]) == h for k,h in design['extension']['code'].items() if k in files)
         and all(digest(files['tools/wpk9_full/'+k+'.mjs']) == h for k,h in full_timing['code'].items()),
         'incomplete full history study or changed engine')
    files[COMBINED] = (ROOT/COMBINED).read_bytes()
    files[V+'examples/combined.jsonl'] = (ROOT/V/'examples/combined.jsonl').read_bytes()
    context = ''
    if (ROOT/'reports/wpk9-context-match.json').exists():
        subprocess.run(['node', 'tools/wpk9_context/report.mjs', 'check'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_context/tables.mjs', 'check'], cwd=ROOT, check=True)
        subprocess.run(['node', 'tools/wpk9_context/external.mjs', 'check'], cwd=ROOT, check=True)
        for suffix in ['.md','-match.json','-external.json']:
            path = 'reports/wpk9-context'+suffix
            files[path] = (ROOT/path).read_bytes()
        study = json.loads(files['reports/wpk9-context-match.json'])
        need(study['plan']['inputs']['sources']['build/wpk2_context'] == digest(files['build/wpk2_context']) and
             all(study['plan']['extension']['code'][k] == digest(files[k])
                 for k in files if k.startswith('tools/wpk9_context/')),
             'practice context policy differs from the evaluated version')
        context = ' [V1、V2、V3 独立长局验收](reports/wpk9-context.md)包含同起点复测及多人底池结果。'
    if (ROOT/'reports/wpk9-guard-match.json').exists():
        for tool in ('report','tables','ablation'):
            subprocess.run(['node', 'tools/wpk9_guard/'+tool+'.mjs', 'check'], cwd=ROOT, check=True)
        for suffix in ['.md','-match.json','-drift.json','-ablation.json','-ablation.md']:
            path = 'reports/wpk9-guard'+suffix
            files[path] = (ROOT/path).read_bytes()
        trial = json.loads(files['reports/wpk9-guard-match.json'])['plan']
        hashes = {**trial['inputs']['sources'],**trial['extension']['code']}
        need(all(digest(files[k]) == h for k,h in hashes.items() if k in files) and
             all(k in hashes for k in files if k.startswith('tools/wpk9_guard/')) and
             all('build/'+k in hashes for k in ['wpk2_guard4','wpk2_context','wpk2_fusion','wpk2_memory']),
             'V4 package mismatch')
        context += ' [V4 变招应对](reports/wpk9-guard.md)包含突变与渐变对照和首次改变动作的收益拆分。'
    for key, extras, runtime, label in [
        ('response', ['path','branch'], ['tools/wpk9_response/controller.mjs','tools/wpk9_response/model.json'],
         'V5 翻前应对'),
        ('focus', ['calibration','shadow','runouts'], ['tools/wpk9_focus/controller.mjs','tools/wpk9_focus/tail.mjs',
         'tools/wpk9_focus/model.json','build/wpk2_focus'], 'V6 重点复核'),
        ('selective', ['ablation','loss','recovery','runouts','branch'], ['tools/wpk9_selective/controller.mjs',
         'tools/wpk9_selective/model.json','tools/wpk9_selective/layers.mjs','build/wpk2_guard4'], 'V7 选择性应对')
    ]:
        prefix = 'reports/wpk9-'+key
        if not (ROOT/(prefix+'-match.json')).exists():
            continue
        validators = {'response':['path'], 'focus':['calibrate','shadow','runouts'],
                      'selective':['ablation','loss','choose','recovery','runouts','branch']}
        for tool in ['report','tables']+validators[key]:
            subprocess.run(['node','tools/wpk9_'+key+'/'+tool+'.mjs','check'],cwd=ROOT,check=True)
        for suffix in ['.md','-match.json']+['-'+x+'.json' for x in extras]:
            path = prefix+suffix
            files[path] = (ROOT/path).read_bytes()
        trial = json.loads(files[prefix+'-match.json'])['plan']
        hashes = {**trial['inputs']['sources'],**trial['extension']['code']}
        need(all(digest(files[k]) == h for k,h in hashes.items() if k in files) and
             all(k in hashes and k in files for k in runtime), key+' package mismatch')
        context += ' ['+label+']('+prefix+'.md)可查看配对实验和风险检查。'
    files['README.md'] = ('# WPK9 v2 阶段实测包\n\n打开 WPK9.command 练习，打开 reports/wpk9-v2.html 查阅成绩。'+context+
        '可选研究桌见 [全量历史训练](reports/wpk9-full.md)、[后台学习](reports/wpk9-offline.md)、[概率校准](reports/wpk9-recalibrated.md)、[渐进贝叶斯](reports/wpk9-hybrid.md)、[动态贝叶斯](reports/wpk9-adaptive.md) 和 [分阶段贝叶斯](reports/wpk9-bayes.md)。'
        '第三轮已完成四项中的两项，其中一项未通过，默认保留静态研究桌。包内只附已完成的报告。'
        '下方完整版说明中提到的另外几项长测不在本包内。\n\n'+(ROOT/'docs/wpk9-v2-offline.md').read_text()+CONTEXT_NOTE).encode()
    files.pop('SHA256SUMS')
    files['SHA256SUMS'] = ''.join(digest(data)+'  '+name+'\n' for name,data in sorted(files.items())).encode()
    return files


def package(files, target, checkpoint=False):
    target.parent.mkdir(parents=True, exist_ok=True)
    need(not target.exists(), 'specify a new archive')
    with TemporaryDirectory(dir=target.parent) as temp:
        output = Path(temp)/target.name
        with ZipFile(output,'x') as z:
            for name,data in sorted(files.items()):
                info = ZipInfo(NAME+'/'+name, (2026,12,29,0,0,0))
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | (0o755 if name in EXECUTABLES else 0o644)) << 16
                z.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        env = {k: os.environ[k] for k in ('PATH','LANG','TMPDIR') if k in os.environ}
        env['HOME'] = str(Path(temp).resolve())
        subprocess.run(['/usr/bin/unzip','-q',str(output.resolve())], cwd=temp, env=env, check=True)
        cwd = Path(temp)/NAME
        with ZipFile(output) as z:
            need(sorted(z.namelist()) == sorted(NAME+'/'+k for k in files), 'unexpected member')
        for f,b in files.items():
            need((cwd/f).read_bytes() == b,'round trip mismatch')
            need(os.access(cwd/f,os.X_OK) == (f in EXECUTABLES), 'bad executable flag for '+f)
        def run(args, buf=b''):
            step = subprocess.run(args, input=buf, cwd=cwd, env=env, stdout=subprocess.PIPE)
            if step.returncode:
                last = step.stdout.decode('utf-8', errors='replace').strip().splitlines()
                tail = last[-1][:250] if last else 'no response'
                raise RuntimeError(f'Package check failed for {args}, exit {step.returncode}, {tail}')
            return step.stdout
        run(['/usr/bin/shasum','-a','256','-c','SHA256SUMS'])
        specs = [json.loads(x) for x in run(['node',ENTRY,'--list']).splitlines()]
        need(specs == json.loads(files[V+'release.json'])['rooms'], 'incorrect models')
        data = files[V+'examples/public.jsonl']
        sample = json.loads(data.splitlines()[0])
        for room in specs:
            q = dict(sample, profile=room['profile'], mode=room['mode'])
            data += (json.dumps(q)+'\n').encode()
        results = [json.loads(x) for x in run(['node',ENTRY], data).splitlines()]
        need(len(results)==len(data.splitlines()) and [r['panel'] for r in results[-6:]]==list(range(6)),
             'room routing')
        need(all(r['action'] in r['actions'] and not r['limited'] and not r.get('fallback')
                 and r['version']==specs[r['panel']]['file'] for r in results), 'engine verification')
        if 'build/wpk2_history' in files:
            session=[json.loads(x) for x in run(['node',SEQUENCE],files[V+'examples/session.jsonl']).splitlines()]
            need(len(session)==16 and session[-1]['adapted'] and session[-1]['historyHands']==14 and
                 session[-1]['action']=='x' and session[-1]['baseAction']=='r116' and
                 all(r['completed'] and r['hand']==i+1 for i,r in enumerate(session[1:-1])),
                 'sequential replay failed')
            results.append(session[-1])
        dynamic=[json.loads(x) for x in run(['node',FUSION],files[V+'examples/session.jsonl']).splitlines()]
        test=dynamic[-1]
        limits=test['fusion']
        need(len(dynamic)==16 and test['historyHands']==limits['observed']==14 and
             test['action'] in test['actions'] and not test['limited'] and limits['considered']
             and 0<limits['weight']<1 and limits['tv']<=limits['tvBudget']+1e-6
             and limits['cost']<=limits['costBudget']+1e-5,'unprotected adaptive decision')
        results.append(test)
        protect = [json.loads(x) for x in run(['node',BALANCE],files[V+'examples/balance.jsonl']).splitlines()]
        decision = protect[-1]
        cert = decision['balance']
        need(len(protect)==16 and decision['historyHands']==cert['observed']==14 and
             decision['action'] in decision['actions'] and not decision.get('fallback') and
             not decision['limited'] and cert['hands']==1081 and cert['steps']==160 and
             cert['worst']>=cert['lower']-cert['budget']-1e-6 and cert['worst']<=cert['upper']+1e-6,
             'river strategy replay failed')
        results.append(decision)
        if 'tools/wpk9_pool/play.mjs' in files:
            trained = json.loads(files[V+'pool/selected.json'])['ids']
            for mode in ['fixed','memory','river']:
                key = 'balance' if mode=='river' else 'session'
                table = run(['node','tools/wpk9_pool/play.mjs',mode],files[V+'examples/'+key+'.jsonl'])
                sample = json.loads(table.splitlines()[-1])
                need(sample['mode']==trained[mode] and sample['historyHands']==14 and
                     sample['action'] in sample['actions'] and not sample.get('fallback') and
                     not sample['limited'],'self-play decision failed')
                if mode=='river':
                    need(sample['balance']['hands']==1081,'self-play river solve failed')
                results.append(sample)
            event = run(['node','tools/wpk9_selector/play.mjs'],files[V+'examples/selector.jsonl'])
            chosen = json.loads(event.splitlines()[-1])
            need(chosen['mode']=='selector' and chosen['fusion']['selector']['hands']==28 and
                 chosen['fusion']['selector']['expert']=='memory1' and chosen['action']=='r39' and
                 chosen['action'] in chosen['actions'] and not chosen.get('fallback') and
                 not chosen['limited'],'table selector example failed')
            results.append(chosen)
            for strategy in ['recall','envelope']:
                executable = 'tools/wpk9_'+strategy+'/play.mjs'
                table = run(['node',executable],files[V+'examples/balance.jsonl'])
                sample = json.loads(table.splitlines()[-1])
                need(sample['mode']==trained['river'] and sample['historyHands']==14 and
                     sample['action'] in sample['actions'] and not sample.get('fallback') and
                     not sample['limited'] and sample['balance']['hands']==1081,'new defense example failed')
                if strategy=='envelope':
                    e = sample['balance']['envelope']
                    need('proof' not in e and e['after']['bound']<=sample['balance']['budget']+1e-6,
                         'unexpected range risk')
                results.append(sample)
        if COMBINED in files:
            rounds = [json.loads(x) for x in run(['node',COMBINED],files[V+'examples/combined.jsonl']).splitlines()]
            need(len(rounds)>=12 and rounds[-1]['route']=='multi' and rounds[-1]['known']>0 and
                 not rounds[-1]['limited'] and rounds[-1]['action'] in rounds[-1]['actions'] and
                 rounds[-1]['historyHands']==len(rounds)-2,'combined decision example failed')
            results.append(rounds[-1])
        play_script = b"""
import {Practice} from './tools/wpk9_play/match.mjs'
import {TrainingService} from './tools/wpk9_offline/service.mjs'
import {TrainingService as FullTrainer} from './tools/wpk9_full/service.mjs'
import {example} from './tools/wpk9_offline/train.mjs'
import {setTimeout as sleep} from 'node:timers/promises'
import {join} from 'node:path'
import {existsSync} from 'node:fs'
const learner = new TrainingService()
try {
  const row=Float64Array.from(example({paid:.35,raise:.21,weights:[.25,.25,.25,.25]},2,2))
  for(let i=0;i<100;i++)learner.commit(row)
  const stop=performance.now()+10000
  while(learner.status().training&&performance.now()<stop)await sleep(10)
  if(learner.status().pendingThrough!==100||learner.status().activeThrough!==0)
    throw Error('missing background trainer')
  for(let i=0;i<50;i++)learner.commit(row)
  if(learner.status().activeThrough!==100)throw Error('background promotion failed')
} finally {learner.close()}
// Both stores are temporary siblings of the unpacked package. They cannot
// accidentally prime each other or become members of the archive.
const directory=join(process.cwd(),'..','worker-data')
const fullDirectory=join(process.cwd(),'..','practice-data')
const full=new FullTrainer({directory})
try {
  const row=Float64Array.from(example({paid:.35,raise:.21,weights:[.25,.25,.25,.25]},2,2))
  for(let i=0;i<100;i++)full.commit(row)
  const stop=performance.now()+30000
  while(full.status().trainedThrough!==100&&!full.status().failures&&performance.now()<stop)await sleep(20)
  const s=full.status()
  if(s.trainedThrough!==100||s.trainedRows!==100||s.failures||s.activeThrough!==0)
    throw Error('missing full history worker')
} finally {full.close()}
let opportunities=0
for(let n=0;n<2;n++){
  const table=new Practice({fullDirectory})
  try{
    const s=await table.accept({revision:0,op:'start',style:'fulltrain',room:0,depth:100})
    if(s.style!=='fulltrain'||s.status!=='research'||s.observed!==0||s.carried||s.remembered||
       s.learning.hands!==n||s.learning.opportunities!==opportunities||s.learning.activeThrough!==0||
       s.profiles.length!==9||s.profiles[0]!==null||s.profiles.slice(1).some(p=>p.hands!==0)||
       s.last.length||JSON.stringify(s).includes(fullDirectory))
      throw Error('full history restart did not isolate the new table')
    if(n===0){
      const end=await table.accept({revision:s.revision,op:'watch'})
      opportunities=new Set(end.events.filter(e=>e.street===0).map(e=>e.seat)).size
      if(!end.done||end.final.invalid||end.final.first||end.observed!==1||
         !end.final.reviews[0].fusion.fulltrain||end.final.reviews[0].fusion.modelThrough!==0||
         end.learning.hands!==1||!opportunities||end.learning.opportunities!==opportunities||
         end.profiles.slice(1).some(p=>p.hands!==1)||!existsSync(join(fullDirectory,'public-v1.sqlite')))
        throw Error('full history practice did not record exactly one public hand')
      const fresh=await table.accept({revision:end.revision,op:'start',style:'fulltrain',room:0,depth:100})
      if(fresh.observed||fresh.last.length||fresh.profiles.slice(1).some(p=>p.hands!==0)||
         fresh.learning.hands!==1||fresh.learning.opportunities!==opportunities)
        throw Error('full history table switch did not reset local profiles')
    }
  } finally {table.close()}
}
const g = new Practice({fullDirectory})
try {
  const first = await g.accept({revision:0,op:'start',room:0,depth:100,style:'mixed'})
  const end = await g.accept({revision:first.revision,op:'watch'})
  if(end.observed!==1||end.final.invalid||end.final.first)throw Error('bad mixed practice table')
  const start = await g.accept({revision:end.revision,op:'start',room:0,depth:100,
    style:'round',substitute:'jointFull'})
  const last = await g.accept({revision:start.revision,op:'watch'})
  if(last.observed!==1||last.final.invalid||last.final.first||last.lineup[0]!=='jointFull'||
     new Set(last.lineup).size!==9)throw Error('bad nine-policy practice table')
  const dynamic = await g.accept({revision:last.revision,op:'start',style:'fusion',room:0,depth:100})
  const played = await g.accept({revision:dynamic.revision,op:'play',action:'f'})
  const book = g.notebook()
  if(book.rows.length!==1||!played.done||played.final.invalid)throw Error('invalid practice save')
  const reset = await g.resume({revision:played.revision,op:'resume',notebook:book})
  const check = await g.accept({revision:reset.revision,op:'watch'})
  if(check.final.invalid||check.carried!==1||check.observed!==2||check.remembered!==1||
     check.final.reviews[0].fusion.observed!==1)throw Error('invalid practice resume')
  const bayes = await g.accept({revision:check.revision,op:'start',style:'bayes',room:0,depth:100})
  let cursor = await g.accept({revision:bayes.revision,op:'watch'})
  if(bayes.observed!==0||cursor.observed!==1||cursor.final.invalid||cursor.final.first||
     cursor.status!=='research'||cursor.remembered||cursor.profiles.length!==9||
     cursor.profiles[0]!==null||cursor.profiles.slice(1).some(p=>p.hands!==1))
    throw Error('bad Bayesian practice table')
  const adaptive = await g.accept({revision:cursor.revision,op:'start',style:'adaptive',room:0,depth:100})
  cursor = await g.accept({revision:adaptive.revision,op:'watch'})
  if(adaptive.observed!==0||cursor.observed!==1||cursor.final.invalid||cursor.final.first||
     cursor.status!=='research'||cursor.remembered||cursor.profiles.length!==9||
     cursor.profiles[0]!==null||cursor.profiles.slice(1).some(p=>p.hands!==1||!p.speeds))
    throw Error('bad dynamic Bayesian practice table')
  const hybrid = await g.accept({revision:cursor.revision,op:'start',style:'hybrid',room:0,depth:100})
  cursor = await g.accept({revision:hybrid.revision,op:'watch'})
  if(hybrid.observed!==0||cursor.observed!==1||cursor.final.invalid||cursor.final.first||
     cursor.status!=='research'||cursor.remembered||cursor.profiles.length!==9||
     cursor.profiles[0]!==null||cursor.profiles.slice(1).some(p=>p.hands!==1||!p.speeds)||
     !cursor.final.reviews[0].fusion.hybrid||cursor.final.reviews[0].fusion.weight!==0)
    throw Error('bad hybrid practice table')
  for(const version of [1,2,3]){
    const style='context'+version
    const table=await g.accept({revision:cursor.revision,op:'start',style,room:0,depth:100})
    cursor=await g.accept({revision:table.revision,op:'watch'})
    const f=cursor.final.reviews[0].fusion
    if(table.observed||cursor.observed!==1||cursor.final.invalid||cursor.final.first||
       cursor.status!=='research'||cursor.remembered||cursor.profiles.slice(1).some(p=>p.hands!==1)||
       f.contextVersion!==version||f.observed!==0||!Number.isFinite(f.context))
      throw Error('bad context practice table '+style)
  }
  const guarded4=await g.accept({revision:cursor.revision,op:'start',style:'guard4',room:0,depth:100})
  cursor=await g.accept({revision:guarded4.revision,op:'watch'})
  if(guarded4.observed||cursor.observed!==1||cursor.final.invalid||cursor.status!=='research'||
     !cursor.final.reviews[0].fusion.guard4||cursor.final.reviews[0].fusion.guard4.attempted)
    throw Error('bad guarded V4 practice table')
  for(const style of ['response5','focus6','selective7']){
    const table=await g.accept({revision:cursor.revision,op:'start',style,room:0,depth:100})
    cursor=await g.accept({revision:table.revision,op:'watch'})
    const trace=cursor.final.reviews[0].fusion[style]
    if(table.observed||cursor.observed!==1||cursor.final.invalid||cursor.status!=='research'||
       !trace||trace.error||trace.attempted||trace.accepted||trace.moved)
      throw Error('bad preflop practice table '+style)
  }
  const calibrated = await g.accept({revision:cursor.revision,op:'start',style:'recalibrated',room:0,depth:100})
  cursor = await g.accept({revision:calibrated.revision,op:'watch'})
  if(calibrated.observed!==0||cursor.observed!==1||cursor.final.invalid||cursor.final.first||
     cursor.status!=='research'||cursor.remembered||cursor.profiles.length!==9||
     !cursor.final.reviews[0].fusion.recalibrated||cursor.final.reviews[0].fusion.weight!==0||
     cursor.final.reviews[0].fusion.riskScale!==1)
    throw Error('bad probability calibration table')
  for(const style of ['trained','offline']){
    const asyncTable = await g.accept({revision:cursor.revision,op:'start',style,room:0,depth:100})
    cursor = await g.accept({revision:asyncTable.revision,op:'watch'})
    if(cursor.final.invalid||cursor.learning.hands!==1||cursor.learning.activeThrough!==0||
       !cursor.final.reviews[0].fusion[style]||cursor.final.reviews[0].fusion.modelThrough!==0)
      throw Error('bad offline training table '+style)
  }
  if(cursor.pool){
    for(const style of ['population','guarded','calibrated','envelope','selector']){
      const table=await g.accept({revision:cursor.revision,op:'start',style,room:0,depth:100})
      const hand=await g.accept({revision:table.revision,op:'play',action:'f'})
      const notebook=g.notebook()
      if(table.model!==table.pool[style]||hand.final.invalid||notebook.rows.length!==1)
        throw Error('bad self-play practice table '+style)
      const restored=await g.resume({revision:hand.revision,op:'resume',notebook})
      cursor=await g.accept({revision:restored.revision,op:'watch'})
      if(cursor.final.invalid||cursor.carried!==1||cursor.observed!==2||cursor.style!==style||
         cursor.status!=='research'||cursor.final.reviews[0].fusion.observed!==1)
        throw Error('bad self-play practice resume '+style)
      if(['calibrated','envelope'].includes(style)&&cursor.final.reviews[0].fusion.seats.some(s=>s.postWeights?.length!==3))
        throw Error('missing preflop or postflop memory')
      if(style==='selector'&&cursor.final.reviews[0].fusion.selector.expert!=='origin')
        throw Error('unexpected early strategy change')
    }
    const table=await g.accept({revision:cursor.revision,op:'start',style:'generations',
      room:0,depth:100,substitute:'river2'})
    const result=await g.accept({revision:table.revision,op:'watch'})
    if(!result.done||result.final.invalid||result.observed!==1||result.lineup[0]!=='river2'||
       new Set(result.lineup).size!==9)throw Error('invalid three-generation match')
  }
} finally {g.close()}
"""
        run(['node','--input-type=module'],play_script)
        sample_run=run(['./WPK9.command','--check'])
        need(sample_run.startswith(b'PASS practice replay '),'unable to play duplicate hand')
        choice=json.loads(run(['node','tools/wpk9_play/selection.mjs']))
        final=json.loads(run(['node','tools/wpk9_play/graduation.mjs']))
        if V+'practice.json' in files:
            approved=json.loads(files[V+'fusion/release.json'])
            need(choice==approved['selection'] and test['mode']==approved['policy'],'default changed')
            if checkpoint:
                need(choice==final and not final['accepted'] and final['style']=='static' and
                     V+'finalist/release.json' not in files,'checkpoint promoted')
            else:
                last=json.loads(files[V+'finalist/release.json'])['choice']
                need(last==final['third'] and final['style']==(last['style'] if last['promote'] else choice['style']),
                     'graduation mismatch')
        else:
            need(choice==final==dict(style='static',accepted=[],verdicts=None),'preview promoted')
        status='validated_offline' if final['accepted'] else 'research'
        need(sample_run.decode().strip().endswith(' '+final['style']+' '+status),'wrong default table')
        print(sample_run.decode().strip())
        os.link(output,target)
    print('PASS',target,target.stat().st_size,'bytes',len(results),'decisions',digest(target.read_bytes()))


if __name__ == '__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('output',type=Path)
    modes=ap.add_mutually_exclusive_group()
    modes.add_argument('--preview',action='store_true',help='weights and examples only, always marked research')
    modes.add_argument('--checkpoint',action='store_true',help='two completed stages and partial third-round evidence')
    ap.add_argument('--sessions',action='store_true',help='compatibility option, the demo is now always included')
    args=ap.parse_args()
    package(checkpoint_files() if args.checkpoint else inventory(args.preview,args.sessions),
            args.output.resolve(),args.checkpoint)
