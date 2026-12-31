// Fixed public flop probes only. No exam logs, V4 policy or external input.
// Compare V2, V3's continuation mixture, and V3 including its stress term.
#include "../wpk9_context/continuation.hpp"
#include <nlohmann/json.hpp>
#include <iostream>
#include <set>

namespace {
using namespace wpk2;
using namespace wpk2::look;
using Json=nlohmann::json;
constexpr int planning=448, validation=1536, cases=24;
constexpr uint64_t boardSeed=0x712032a4ULL, evalSeed=0x5fe09342ULL;
constexpr int budgetMs=2400;
void check(bool ok,const char* why){if(!ok)throw std::runtime_error(why);}
Deadline timer(){return {Clock::now()+std::chrono::milliseconds(budgetMs)};}

struct Node{
    Betting s{Start{{600,600,600,600,600,600,600,600,600},Seats(511),8,3,6,3}};
    Path p;
    History frames;
    void act(Action a){
        frames.push_back({s,p,a});
        p.add(s,a);
        s.act(s.actor,a);
    }
    explicit Node(int players){
        check(players==3||players==4,"seat count");
        act({Kind::Raise,18});                 // UTG
        for(int i=0;i<9-players;i++)act({Kind::Fold});
        for(int i=1;i<players;i++)act({Kind::Call}); // optional BTN, SB, BB
        check(s.actor==0&&s.street==1,"expected SB to act");
        act({Kind::Raise,42});
        check(s.actor==1&&int(s.live.count())==players&&s.call()==42&&s.can_raise(),"wrong flop");
        for(auto move:{Action{Kind::Call},Action{Kind::Raise,s.min_to()}}){
            auto probe=s;
            probe.act(1,move);
            check(probe.actor==2&&probe.can_raise(),"UTG has no raise option");
            probe.act(2,{Kind::Raise,probe.min_to()});
            if(players==4)probe.act(8,{Kind::Fold});
            check(probe.actor==0&&probe.can_raise(),"SB has no reopened action");
        }
    }
};

// Apply the field solver's *ordinary* scoring rule to the study from
// context::solve. It shares every sample with the stress-adjusted policy.
Advice unpenalized(Advice a,const Schedule& cfg,const Study& r){
    for(int k=0;k<actions;k++)if(a.menu.ok[k]){
        const float value=r.mean[k]-cfg.risk*r.loss[k]-cfg.uncertainty*(r.error[k]-r.error[fold]);
        a.scores[k]=std::lerp(a.scores[k],value,r.fraction);
    }
    a.prob=distribution(a.menu,a.scores,cfg.temperature);
    return a;
}

void checked(const Study& r){
    check(r.accepted&&r.attempted&&!r.limited&&!r.enumerated&&r.samples==planning,"incomplete solve");
}
void validate(const Menu& m,const Probs& p){
    for(int k=0;k<=fold;k++)
        check(p[k]>=0&&p[k]<=1&&(m.ok[k]||p[k]==0),"illegal action probability");
    check(std::abs(std::accumulate(p.begin(),p.end(),0.)-1)<1e-6,"bad total mass");
}

Json probe(const Bundle& model,const history::Conditioning& prior,int players,int index,
           Hand h,const Board& flop){
    Node node(players);
    const auto& [s,p,frames]=node;
    const auto hero=s.actor;
    const Advice base(model.value,s,p,h,flop,0);
    const auto& menu=base.menu;
    check(field::strength(model.opt,s,p,base)>0,"search unavailable");
    field::Table rivals(model);
    fusion::Strength trust{};
    // Identical synthetic historical features for all three policies.
    // SB is loose, UTG is aggressive after the flop and BTN tends to call.
    for(int seat:{0,2,8})if(s.live[seat]){
        history::Counter counters;
        const bool opener=seat==2,button=seat==8;
        counters.xy={40,opener?12.:21.,40,opener?10.:6.,0,0,0,0,0,0,0,0,
                     20,button?4.:10.,20,button?5.:8.,20,opener?6.:2.,0,0,0,0,0,0};
        trust[seat]=opener?.35:.65;
        auto& conditioned=rivals.models[seat].emplace(model);
        prior.condition(conditioned,counters.features(),float(.48+.52*trust[seat]));
        rivals.bySeat[seat]=&conditioned;
        ++rivals.known;
    }
    auto anchor=base,v2=base,v3=base;
    const auto ref=polish(model,s,p,frames,h,flop,0,planning,timer(),anchor);
    const auto a=field::solve(model,rivals,s,p,frames,h,flop,planning,timer(),v2);
    context::Trace trace;
    const auto b=context::solve(model,rivals,s,p,frames,h,flop,planning,timer(),v3,trust,&trace);
    checked(ref);checked(a);checked(b);
    check(a.trials==b.trials&&a.field==b.field&&a.effective==b.effective&&
          a.fraction==b.fraction&&trace.worlds==planning,"unmatched solver inputs");
    const auto parity=unpenalized(base,model.opt,a),sample=unpenalized(base,model.opt,b);
    check(parity.scores==v2.scores&&parity.prob==v2.prob,"field score reconstruction mismatch");
    if(index==0){
        auto control=base;
        fusion::Strength certain{};
        certain.fill(1);
        context::Trace t;
        const auto r=context::solve(model,rivals,s,p,frames,h,flop,planning,timer(),control,certain,&t);
        checked(r);
        check(r.mean==a.mean&&r.error==a.error&&r.loss==a.loss&&t.penalty==0&&
              control.prob==v2.prob,"no-tilt negative control");
    }
    const auto conf=fusion::confidence(s,p,trust);
    Json policies=Json::array();
    for(const auto* candidate:std::array<const Advice*,3>{&v2,&sample,&v3}){
        validate(menu,candidate->prob);
        const fusion::Blend mix(menu,anchor.prob,candidate->prob,anchor.scores,fusion::limits(1),conf);
        validate(menu,mix.result);
        policies.push_back({{"response",candidate->prob},{"prob",mix.result},{"weight",mix.weight}});
    }

    // Freeze policies before starting a disjoint stream. All actions are
    // repriced on each common world. A fold has zero *incremental* value.
    Deck deck(h,flop);
    const auto visible=public_prefixes(flop);
    std::vector<Range> ranges;
    for(int i=1;i<9;i++){
        const int seat=(hero+i)%9;
        if(!s.live[seat])continue;
        auto& x=ranges.emplace_back();
        check(x.infer(seat,*rivals.bySeat[seat],deck,frames,visible,0,timer()),"range evaluation");
        check(x.effective==a.effective[ranges.size()-1]&&x.field==a.field[ranges.size()-1],
              "evaluation ranges differ");
    }
    const auto seed=hash64(evalSeed+index*2+players-3);
    check(seed!=0xfb18991ba55eULL,"planning seed reused");
    Draws draws{seed};
    Study eval;
    context::Trace replies;
    std::array<std::array<int64_t,6>,2> chips{};
    for(int i=0;i<validation;i++){
        World w;
        check(w.sample(hero,h,flop,deck,ranges,draws,eval),"invalid evaluation world");
        for(int k=0;k<actions;k++)if(menu.ok[k]){
            chips[0][k]+=field::play(w,model,rivals.bySeat,s,p,menu.move[k],nullptr);
            const auto z=context::rollout(w,model,rivals.bySeat,s,p,menu.move[k],trust,3,validation,replies);
            chips[1][k]+=int64_t(z.net);
        }
    }
    Json legal=Json::array();
    for(int k=0;k<=fold;k++){
        if(!menu.ok[k])legal.push_back(nullptr);
        else if(k==0)legal.push_back("c");
        else if(k==fold)legal.push_back("f");
        else legal.push_back("r"+std::to_string(menu.move[k].to));
    }
    return {{"index",index},{"players",players},{"cards",std::array{h[0],h[1],flop[0],flop[1],flop[2]}},
            {"seed",std::to_string(seed)},{"pot",s.pot},{"legal",legal},{"anchor",anchor.prob},
            {"policies",policies},{"validationChips",chips},{"validationTrials",eval.trials},
            {"planTrials",a.trials},{"penalty",trace.penalty},{"replies",trace.replies},
            {"reraises",trace.reraises},{"raiseEvalReraises",replies.reraises}};
}
} // namespace

int main()try{
    const Bundle model("versions/wpk9-v2/models/t7pd.wpk");
    const history::Conditioning prior("versions/wpk9-v2/history/history.wph");
    Json rows=Json::array();
    Draws input{boardSeed};
    for(int i=0;i<=cases;i++){
        // Probe 0 reproduces the public C++ regression fixture. It is not
        // a fresh draw and is kept outside all aggregate estimates.
        std::array<int,5> cards{12,24,38,19,0};
        if(i>0){
            std::set<int> used;
            for(auto& c:cards)do{c=int(input.get()*52);}while(!used.insert(c).second);
        }
        for(int n:{3,4})rows.push_back(probe(model,prior,n,i,{cards[0],cards[1]},{cards[2],cards[3],cards[4]}));
    }
    Json result={{"planning",planning},{"validation",validation},{"budgetMs",budgetMs},
                 {"boardSeed",boardSeed},{"evalSeed",evalSeed},{"rows",rows}};
    std::cout<<result.dump()<<'\n';
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
