"""Produce a standalone, network-free WPK9 Arena viewer from local scorecards."""
import json
import sys
from pathlib import Path


def panel_data(source, track):
    raw = json.loads(Path(source).read_text())
    c = raw['config']
    if (raw['schema'] != 'wpk9-arena-v4' or c['track'] != track or raw['promoted'] is not None
            or len(raw['panels']) != 36 or c['room_ids'] != list(range(6))):
        raise ValueError('expected a complete six-room Arena scorecard')
    rows = []
    for p in raw['panels']:
        rows.append([p['index'], p['lineup'], {
            key: [r['absolute']['mean'], r['paired']['mean'], r['paired']['lower'],
                  r['paired']['upper'], r['es5'], p['stats'][key]['changed_actions'],
                  p['stats'][key]['fallbacks'], p['stats'][key]['decisions']]
            for key, r in p['ladder']['ratings'].items()
        }])
    return dict(config=c, baseline=raw['panels'][0]['ladder']['baseline'],
                ranking=raw['ranking'], rows=rows, overall=raw['marginals']['all']['scores'])


HTML = """<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>WPK9 · 满九人内部天梯</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f5f1;color:#192e2b;font:15px/1.6 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{width:min(1120px,94%);margin:32px auto}header,.bar{display:flex;flex-wrap:wrap;align-items:center;gap:12px;justify-content:space-between}
small,footer,.muted{color:#506562;font-size:13px}h1,h2,p{margin:6px 0}h1{letter-spacing:-1px;font-size:clamp(24px,4vw,38px)}h2{font-size:18px}
b{font-weight:650}.brand{font:600 12px monospace;letter-spacing:2px;color:#08624f}
button,select{border:1px solid #ced8d4;border-radius:7px;padding:9px 12px;font:inherit;color:inherit;background:white;cursor:pointer}
button[aria-pressed=true]{background:#164e42;color:white;border-color:#164e42}
aside{padding:12px 16px;background:#fff2db;border-left:4px solid #b97014;color:#673f15;margin:16px 0}
#cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin:16px 0}
article,section{background:white;border:1px solid #d4ded9;border-radius:12px;padding:19px}
.num{font-size:28px;font-weight:650;margin:6px 0;line-height:1.25}.pos{color:#06634a}.neg{color:#ad422f}
.scroll{overflow:auto;margin:14px -8px 0}table{border-collapse:collapse;width:100%;white-space:nowrap;text-align:right;font-size:14px}
th,td{padding:9px 10px;border-bottom:1px solid #e6ebe8}td:first-child,th:first-child,td:nth-child(2),th:nth-child(2){text-align:left}
th{color:#49615a;background:#f5f7f6;font-size:13px}tr:hover{background:#f1f9f5}
label{display:inline-flex;gap:5px;align-items:center;margin:2px;font-size:13px}
footer{padding:16px 0}#filters{display:flex;flex-wrap:wrap;gap:4px}#meta{margin-top:10px}
@media(max-width:710px){#cards{grid-template-columns:1fr;gap:8px}main{margin:15px auto}article,section{padding:12px}.num{font-size:22px}select,button{padding:7px}}
</style>
<main>
<header><div><div class="brand">WPK9 &nbsp; / &nbsp; ARENA &nbsp; 04</div><h1>满九人内部天梯</h1></div>
<div><button id="pop">模拟人群</button> <button id="old">历史对照</button></div></header>
<div id="meta" class="muted"></div><aside id="warning"></aside>
<h2>全场排名 <small>每个房规与阵容组合等权 · 抽水后 bb/100</small></h2>
<div id="cards"></div>
<section><div class="bar"><h2>分桌对照</h2><div id="filters">
<label>候选<select id="policy"></select></label>
<label>前注<select id="ante"><option value="">全部</option><option value="0">ABA</option><option value="1">ABB</option></select></label>
<label>费用<select id="fee"><option value="">全部</option><option value="0">见翻牌抽</option><option value="1">每手抽</option><option value="2">固抽 100</option></select></label>
<label>阵容<select id="pool"></select></label></div></div>
<p class="muted" id="note"></p>
<div class="scroll"><table><thead><tr><th>房规</th><th>阵容</th><th>净收益</th><th>配对差</th><th>差值下界 / 上界</th><th>ES₅ 损失 BB</th><th id="last"></th></tr></thead><tbody></tbody></table></div>
</section>
<footer>大小盲 3/6，每手 9 人发牌，初始 100 BB，手间延续余额。比例抽水为 3%，封顶 3 BB。固抽在退还未跟注筹码后全桌底池达到 100 时收一次 100。未计保险。<br>
各桌收益与差值的单位均为 bb/100。上下界为按独立牌序块、每个方向单独做多重比较校正的近似单侧界。横线表示样本不足或无法估计。ES₅ 为最差 5% 连续百手窗口的平均损失，越大越差。20 块时只对应一个窗口，尾部风险仍不确定。<br>
本页仅使用本地离线仿真结果。筛选只改变分桌明细，完整排名始终保留。画像未经真实牌谱校准，所有版本均未晋级。</footer>
</main>
<script>
const reports=REPORT_DATA, el=id=>document.getElementById(id);
const labels={blueprint:'自博弈基础策略',prior:'未训练先验',adaptive:'有限调整',research:'v0.4 研究候选',nit:'紧弱岩石',station:'松弱跟注站',maniac:'盲目激进鱼',fit_or_fold:'翻前松翻后紧',reg:'常规客',mix:'混合桌'};
const name=x=>labels[x]??x, fmt=x=>x==null?'—':x.toFixed(2), tone=x=>x>0?'pos':x<0?'neg':'';
function add(parent,tag,text,cls=''){let n=document.createElement(tag);n.textContent=text;n.className=cls;parent.append(n);return n}
function opts(id,values){el(id).replaceChildren();for(const k of values)el(id).add(new Option(k?name(k):'全部',k))}
let report,historyMode;
function show(i){
  report=reports[i];historyMode=i===1;
  for (const [j,t] of ['pop','old'].entries())el(t).setAttribute('aria-pressed',j===i);
  const c=report.config;
  el('meta').textContent=c.blocks+' 个独立牌序块 × '+c.hands+' 手 · 复用到 36 桌组合 · 每版 '+report.ranking[0].hands.toLocaleString()+' 手 · 每块 '+c.rotations+' 次座位轮换';
  el('warning').textContent=historyMode?'历史对照只验证版本兼容和运行表现。每个决策目标 '+c.iterations+' 次迭代，样本和搜索深度均不足以判断强弱。':'只比较轻量策略。每桌独立牌序有限，场次之间不共享对手历史。排名不能证明长期盈利。';
  el('cards').replaceChildren();
  report.ranking.forEach(({id,bb100},rank)=>{
    const s=report.overall[id],item=add(el('cards'),'article','');
    add(item,'b',(rank+1)+'　'+name(id));add(item,'div',fmt(bb100),'num '+tone(bb100));
    add(item,'div',id===report.baseline?'本组基准':'相对基准 '+fmt(s.paired.mean)+' bb/100','muted');
    add(item,'small',historyMode?'回退 '+s.fallbacks+' / '+s.decisions+' 次决策':'净筹码 '+s.net_chips.toLocaleString()+' · 调整出牌 '+s.changed+' 次');
  });
  opts('policy',Object.keys(report.overall));el('policy').value=historyMode?'research':'adaptive';
  opts('pool',['',...c.lineups]);rows()
}
function rows(){
  const id=el('policy').value, body=document.querySelector('tbody');body.replaceChildren();
  el('last').textContent=historyMode?'回退 / 决策':'调整出牌次数';
  for(const [i,style,values] of report.rows){
    if([['ante',Math.floor(i/3)],['fee',i%3],['pool',style]].some(([k,x])=>el(k).value && el(k).value!==String(x)))continue;
    const [mean,delta,lo,hi,tail,changed,fallbacks,total]=values[id], tr=add(body,'tr','');
    add(tr,'td',(i<3?'ABA':'ABB')+' · '+['见翻牌抽','每手抽','固抽 100'][i%3]);add(tr,'td',name(style));
    add(tr,'td',fmt(mean),tone(mean));add(tr,'td',fmt(delta),tone(delta));add(tr,'td',fmt(lo)+' / '+fmt(hi));
    add(tr,'td',fmt(tail));add(tr,'td',historyMode?fallbacks+' / '+total:changed);
  }
  el('note').textContent=body.rows.length+' 个组合 · 配对差为候选减去'+name(report.baseline)+' · 同一牌序内比较';
}
el('pop').onclick=()=>show(0);el('old').onclick=()=>show(1);
document.querySelectorAll('select').forEach(e=>e.onchange=rows);show(0)
</script></html>"""


if __name__ == '__main__':
    pop, history, out = sys.argv[1:]
    data = [panel_data(pop, 'population'), panel_data(history, 'history')]
    with Path(out).open('x') as f:
        f.write(HTML.replace('REPORT_DATA', json.dumps(data, allow_nan=False, separators=(',', ':')).replace('<', r'\u003c')))
