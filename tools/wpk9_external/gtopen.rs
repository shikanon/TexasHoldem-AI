// Offline adapter to GTOpen's CPU PreflopSolver. Run in the pinned source tree.
use serde_json::{json, Value, Map};
use solver::preflop::{estimate_tree, equity::{EquityTable, EXACT_PATH}, PreflopConfig, PreflopSolver};
use std::{sync::Arc, time::Instant, fs};

fn chips(bb:f64)->i32 {
    let c = bb*6.0;
    assert!((c-c.round()).abs()<1e-7);
    c.round() as i32
}

// Export first-in and direct responses. Restrict the saved rows only,
// leaving all descendant nodes in the actual solver's traversal.
fn visit(s:&PreflopSolver, id:usize, path:&str, entries:u8, rows:&mut Map<String,Value>) {
    let node=&s.nodes[id];
    if node.actions.is_empty() || entries>2 {return}
    let seat=node.actor as usize;
    let p=s.average_strategy(id);
    let mut actions=Vec::new();
    for (i, a) in node.actions.iter().enumerate() {
        let token=match a.kind.as_str() {
            "fold"=>"f".into(), "call"=>"c".into(), "check"=>"x".into(),
            "raise"|"jam"=>format!("r{}",chips(a.to)), _=>panic!("unknown action")
        };
        visit(s,s.child(id,i),&format!("{path}{seat}{token}."),entries+u8::from(token!="f"),rows);
        actions.push(token);
    }
    let mut cdf=vec![];
    for h in 0..169 {
        let mut sum=0.0f64;
        for a in 0..actions.len() {
            let x=p[a*169+h] as f64;
            assert!(x.is_finite() && x>=0.0);
            sum += x;
            if a+1<actions.len() { cdf.push((sum.min(1.0)*65535.).round() as u16); }
        }
        assert!((sum-1.0).abs()<1e-5);
    }
    assert!(rows.insert(path.into(),json!([seat,actions,cdf])).is_none());
}

fn main()->Result<(), Box<dyn std::error::Error>> {
    let args:Vec<String>=std::env::args().collect();
    let cfg:PreflopConfig=serde_json::from_str(&fs::read_to_string(&args[1])?)?;
    let n:u32=args[2].parse()?;
    let plan=estimate_tree(&cfg)?;
    eprintln!("{} nodes, {} decisions, {} MB",plan.nodes,plan.action_nodes,plan.arena_len*8/1_000_000);
    if n==0 {return Ok(())}
    assert!(!plan.truncated && plan.nodes < 150000);
    let eq=Arc::new(EquityTable::load_or_build_exact(EXACT_PATH));
    let mut s=PreflopSolver::new(cfg,eq)?;
    let root=&s.nodes[0];
    let ante=chips(s.cfg.ante);
    assert_eq!(s.n,9);
    assert_eq!(root.actor,0);
    assert_eq!(chips(root.pot),9+9*ante);
    for (seat, paid) in root.invested.iter().enumerate() {
        let blind=match seat { 7=>3,8=>6,_=>0 };
        assert_eq!(chips(*paid),ante+blind);
        assert_eq!(chips(s.cfg.left(seat,*paid)),600-ante-blind);
    }
    assert_eq!(s.cfg.rake_pct,3.);
    assert_eq!(s.cfg.rake_cap,3.);
    assert!(!s.cfg.rake_threebet && s.cfg.card_removal);
    assert!(s.realization_note.is_empty() && s.fit.is_some() && !s.prune);
    assert!(s.leaf3_terminals().unwrap()>0 && s.leaf_terminals().is_some() && s.cfg.leaf_net.as_deref()==Some("v4") && s.cfg.leaf_net_3p.as_deref()==Some("v1"));
    let t=Instant::now();
    for i in 1..=n {
        assert!(s.try_iterate());
        if i<=3 || i%10==0 {eprintln!("iteration {i}, elapsed {:.2}s", t.elapsed().as_secs_f64())}
    }
    assert_eq!(n,s.iteration);
    if args.len()<4 {return Ok(())}
    assert!(s.leaf_refreshes()>0);
    let (gaps,evs)=s.gaps_and_evs();
    assert!(gaps.iter().chain(&evs).all(|x|x.is_finite()));
    let mut rows=Map::new();
    visit(&s,0,"",0,&mut rows);
    eprintln!("{} exported nodes, gaps {:?}, evs {:?}",rows.len(),gaps,evs);
    let result=json!({
        "method":"GTOpen CPU DCFR", "hash":"cce623385cd9bf05868a8c05e0715b678b62ad06",
        "config":s.cfg, "ante":ante, "pot":chips(s.nodes[0].pot), "iterations":s.iteration,
        "rake":"floor-chip-on-model-pot-v1","tree":"no-squeeze-no-cold4-v1", "multiway":s.multiway_equity_model(),
        "leafRefreshes":s.leaf_refreshes(),"nodes":plan.nodes,"decisions":plan.action_nodes,
        "gaps":gaps,"evs":evs,"rows":rows
    });
    fs::write(&args[3],serde_json::to_vec(&result)?)?;
    Ok(())
}
