// Optional independent validation of all preflop nodes. Compile as an example
// in the *local* GTOpen checkout after the documented build, never upstream.
use serde_json::{json, Value};
use solver::preflop::{equity::{EquityTable, EXACT_PATH}, PreflopSolver};
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::{env, fs, sync::Arc};

fn chips(bb:f64) -> i64 {
    let n = bb * 6.;
    assert!((n.round() - n).abs() < 1e-8);
    n.round() as i64
}

fn walk(s:&PreflopSolver, k:usize, path:&mut Vec<Value>, paths:&mut Vec<Vec<Value>>) {
    paths[k] = path.clone();
    let nd = &s.nodes[k];
    for (i, a) in nd.actions.iter().enumerate() {
        let token = match a.kind.as_str() {
            "fold"=>"f".into(), "call"=>"c".into(), "check"=>"x".into(),
            "raise"|"jam"=>format!("r{}",chips(a.to)), _=>panic!("unknown action")
        };
        path.push(json!([(nd.actor+2)%9, token]));
        walk(s, s.child(k,i), path, paths);
        path.pop();
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args().skip(1);
    let mut child = Command::new(args.next().unwrap())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    let mut dealer = child.stdin.take().unwrap();
    let mut replies = BufReader::new(child.stdout.take().unwrap()).lines();
    let eq = Arc::new(EquityTable::load_or_build_exact(EXACT_PATH));
    for file in args {
        let table:Value = serde_json::from_str(&fs::read_to_string(&file)?)?;
        let cfg = serde_json::from_value(table["config"].clone())?;
        let mut s = PreflopSolver::new(cfg,eq.clone())?;
        let ante = chips(s.cfg.ante);
        let profile = if ante == 3 {"wpk9-each-1sb"} else {"wpk9-each-1bb"};
        assert_eq!(table["nodes"],s.nodes.len());
        let mut paths = vec![vec![];s.nodes.len()];
        walk(&s,0,&mut vec![],&mut paths);
        let mut folds = 0;
        let mut flops = 0;
        for (nd,path) in s.nodes.iter().zip(paths) {
            let q = json!({"sb":3,"bb":6,"button":8,"stack":[600,600,600,600,600,600,600,600,600],
                           "profile":profile,"actions":path});
            writeln!(dealer,"{}",q)?;
            let r:Value = serde_json::from_str(&replies.next().unwrap()?)?;
            assert!(r.get("error").is_none(),"{q} => {r}");
            let mut paid:Vec<_> = nd.invested.iter().map(|&x|chips(x)).collect();
            if nd.live.count_ones() == 1 {
                // The project returns uncalled chips at closure. The Rust
                // fold-win node still includes them in its gross pot.
                let w = nd.winner as usize;
                let matched = (0..9).filter(|i|*i!=w).map(|i|paid[i]).max().unwrap();
                paid[w] = paid[w].min(matched);
                let mode = if s.cfg.no_flop_no_drop {"flop_only"} else {"every_hand"};
                let want = r["rake_hundredths"][mode].as_i64().unwrap()/100;
                assert_eq!(chips(s.fold_win_rake(nd)),want);
                folds+=1;
            } else if nd.actions.is_empty() {
                assert!(r["street"]==1 || r["closed"]==true);
                flops+=1;
            } else {
                assert_eq!(r["street"],0);
                assert_eq!(r["actor"],(nd.actor+2)%9);
            }
            for (i,c) in paid.iter().enumerate() { assert_eq!(r["paid"][(i+2)%9],*c,"{q}") }
            assert_eq!(r["pot"],paid.iter().sum::<i64>());
        }
        // Exercise the same rake_of function used for matched flop pots,
        // reached through the public fold-win helper with no unmatched bet.
        s.cfg.no_flop_no_drop=false;
        s.nodes[0].invested.fill(0.);
        for pot in 0..=9*600 {
            s.nodes[0].pot=pot as f64/6.;
            assert_eq!(chips(s.fold_win_rake(&s.nodes[0])),(pot*3/100).min(18));
        }
        println!("{file}: {} nodes, {folds} fold wins, {flops} flop/all-in leaves, 5401 rake amounts",s.nodes.len());
    }
    drop(dealer);
    assert!(child.wait()?.success());
    Ok(())
}
