// Exact river EV vs arena scripts, with no abstraction of their bet amounts.
// The script controls only river play. Both versions face the same root ranges.
#define HU_MIX_AUDIT
#include "river_audit.cpp"
#include "hu/river_strategy.hpp"
#include "../src/arena.cpp"

namespace {
constexpr auto stress_suite="hu100-river-stress-v1";
constexpr int stress_ms=30000;

// Both actions end the hand. Weight the opponent's compatible hands BEFORE
// taking the positive part. The reported gaps describe the local gain from
// redirecting just the worse fold/call mass, leaving all raises unchanged.
struct Totals {
    double terminal=0, net=0, bad_fold=0, bad_call=0, folds=0, calls=0;
    int planned=0, fallback=0, extensions=0, reused=0;
    Json json(double mass) const {
        near(terminal/mass,1.);
        require(std::abs(net/mass)<=10000+eps,"impossible expected net");
        return {{"ev_bb",net/(100*mass)},{"overfold_bb",bad_fold/(100*mass)},
            {"overcall_bb",bad_call/(100*mass)},{"fold_prob",folds/mass},{"call_prob",calls/mass},
            {"terminal_mass_ratio",terminal/mass},{"planned",planned},{"fallback",fallback},
            {"extensions",extensions},{"reused",reused}};
    }
};

struct Stress {
    const Audit& audit;
    const Ranges& prior;
    River* net;  // null selects the synthetic cross-check player in test().
    int hero;
    std::string opponent;
    Totals out{};

    Dist test_policy(const State& s) const {
        return s.call()?Dist{{{Kind::Fold},.4},{{Kind::Call},.6}}:Dist{{{Kind::Check},1.}};
    }

    void visit(const State& s,const Ranges& w,PlanSession session,bool abandoned=false) {
        if (s.terminal) {
            const double stake=s.initial-std::max(s.stack[0],s.stack[1]);
            for (int i:audit.ids) if (w[hero][i]>0) {
                double mass=0,show=0;
                for (auto [j,sign]:audit.pairs[i]) {
                    mass+=w[1-hero][j];
                    show+=w[1-hero][j]*sign;
                }
                out.terminal+=mass*w[hero][i];
                out.net+=stake*w[hero][i]*(s.folded<0 ? show : s.folded==hero ? -mass:mass);
            }
            return;
        }
        const auto p=s.actor;
        PolicyTable base;
        const PolicyTable* table=nullptr;
        if (p==hero && net) {
            if (!abandoned && s.history.size()<=32)
                table=session.choose(audit.root,prior,s,stress_ms);
            require(session.status!="timeout","offline solve timed out");
            if (table) {
                require(session.status=="ok" && session.gap_pct>=0 && session.gap_pct<=.3,
                        "invalid solved plan");
                ++out.planned;
                out.extensions+=session.extended && !session.reused;
                out.reused+=session.reused;
            } else {
                abandoned=true;
                ++out.fallback;
                base=net->predict_all(s,16);
                table=&base;
            }
        }
        // Use the exact menu union at this node, including all script sizes.
        std::vector<std::pair<Action,Range>> edges;
        for (int i:audit.ids) if (w[p][i]>0) {
            Dist script;
            if (!table) script=p==hero ? test_policy(s) : scripted(opponent,s,hand_of(i));
            const auto& dist=table?table->at(i):script;
            check_policy(s,dist);
            for (auto [a,probability]:dist) if (probability>0) {
                auto iter=std::find_if(edges.begin(),edges.end(),[a](const auto& e){return e.first==a;});
                if (iter==edges.end()) iter=edges.emplace(edges.end(),a,Range{});
                iter->second[i]=w[p][i]*probability;
            }
            if (p!=hero || !s.call()) continue;
            double mass=0,show=0;
            for (auto [j,sign]:audit.pairs[i]) {
                mass+=w[1-p][j];
                show+=w[1-p][j]*sign;
            }
            const double gain=show*(s.initial-s.stack[p]+s.call())+mass*(s.initial-s.stack[p]);
            const double fold=w[p][i]*prob(dist,{Kind::Fold}), call=w[p][i]*prob(dist,{Kind::Call});
            out.bad_fold+=fold*std::max(0.,gain);
            out.bad_call+=call*std::max(0.,-gain);
            out.folds+=fold*mass;
            out.calls+=call*mass;
        }
        for (const auto& [action,weights]:edges) {
            auto child=s;
            child.act(action);
            auto next=w;
            next[p]=weights;
            visit(child,next,session,abandoned);
        }
    }
};

Json stress_root(const Json& f,River& net) {
    auto root=decode(f);
    require(root.street==3 && !root.terminal && root.actor==1 && root.initial==10000 &&
            !root.bet[0] && !root.bet[1] && root.history.size()<=32 &&
            !root.history.empty() && root.history.back().street<3,
            "expected an unacted HU100 river");
    State p=State::start(root.button);
    Ranges prior;
    for (auto& r:prior) r.fill(1.);
    for (const auto& e:root.history) {
        require(!condition(prior[p.actor],p,net.predict_all(p,16),e.action),
                "off-menu pre-river history");
        advance(p,e.action,root.board);
    }
    require(p==root,"public replay mismatch");
    for (auto& r:prior) normalize(r,root.board);
    // Frozen evaluation weights, if present, NEVER enter a solver.
    const bool native=f.value("native_reach",false);
    require(native!=f.contains("ranges"),"specify either native_reach or frozen ranges");
    if (!native) {
        const auto& r=f.at("ranges");
        require(r.is_array() && r.size()==2 && r[0].is_array() && r[1].is_array() &&
                r[0].size()==1326 && r[1].size()==1326,"incorrect range shape");
    }
    const Audit audit(root,native?prior:f.at("ranges").get<Ranges>());
    const auto opening=net.predict_all(root,16);
    Json row={{"id",f.at("id")},{"public",encode(root)},{"pot_bb",root.pot()/100.},
              {"native_reach",native},{"compatible_mass",audit.mass},{"compatible_pairs",audit.compatible}};
    for (auto name:{"maniac","nit"}) {
        auto& panel=row["opponents"][name];
        for (bool candidate:{false,true}) {
            auto& side=panel[candidate?"new":"old"];
            side=Json::array();
            for (int hero:{0,1}) {
                PlanSession session(candidate);
                if (candidate) session.set_opening(opening);
                Stress stress{audit,prior,&net,hero,name};
                stress.visit(root,audit.weights,session);
                side.push_back(stress.out.json(audit.mass));
            }
        }
        for (auto metric:{"ev_bb","overfold_bb","overcall_bb"}) {
            double delta=0;
            for (int i:{0,1}) delta+=panel["new"][i][metric].get<double>()-
                                    panel["old"][i][metric].get<double>();
            panel["delta"][metric]=delta/2;
        }
    }
    return row;
}

void stress_test() {
    self_test();
    const auto root=decode({{"board","2c3d7s8hQd"},{"actions",{"r500","c","x","x","x","x"}}});
    Ranges w{};
    for (int i:{0,1}) {
        w[i][combo(card("As"),card("Ad"))]=.25;
        w[i][combo(card("Jc"),card("9c"))]=.25;
        w[i][combo(card("As"),card("Kh"))]=.25;
        w[i][combo(card("Jh"),card("9h"))]=.125;
        w[i][combo(card("Qs"),card("Kd"))]=.125;
    }
    const Audit audit(root,w);
    // Sparse hand-pair oracle, including card blockers, cross-checked using
    // game settlements and explicit script probabilities after a hero check.
    for (int hero:{0,1}) for (auto name:{"maniac","nit"}) {
        Stress st{audit,w,nullptr,hero,name};
        st.visit(root,w,PlanSession{});
        st.out.json(audit.mass);
        double net=0,fold_loss=0,call_loss=0,total=0,clairvoyant=0;
        for (int i:audit.ids) {
            double diff=0;
            for (int j:audit.ids) {
                auto a=hand_of(i),b=hand_of(j);
                if (blocked(a,Board{b[0],b[1]})) continue;
                std::array<Hand,2> hands;
                hands[hero]=a; hands[1-hero]=b;
                auto at=root;
                if (hero==1) at.act({Kind::Check});
                const auto stake=w[hero][i]*w[1-hero][j];
                total+=stake;
                for (auto [act,probability]:scripted(name,at,b)) {
                    auto s=at;
                    s.act(act);
                    if (act.kind==Kind::Check) {
                        if (!s.terminal) s.act({Kind::Check});
                        net+=stake*probability*s.payoff(hero,hands);
                    } else {
                        auto fold=s;
                        fold.act({Kind::Fold});
                        s.act({Kind::Call});
                        double f=fold.payoff(hero,hands),c=s.payoff(hero,hands);
                        net+=stake*probability*(.4*f+.6*c);
                        diff+=stake*probability*(c-f);
                        clairvoyant+=stake*probability*std::max(0.,c-f)*.4;
                    }
                }
            }
            fold_loss+=.4*std::max(0.,diff);
            call_loss+=.6*std::max(0.,-diff);
        }
        near(total,audit.mass); near(net,st.out.net);
        near(fold_loss,st.out.bad_fold); near(call_loss,st.out.bad_call);
        require(fold_loss>0 && call_loss>0 && clairvoyant>fold_loss+eps,"inactive oracle");
    }
}
}

int main(int argc,char** argv) try {
    stress_test();
    if (argc==2 && std::string(argv[1])=="--self-test") {
        std::cout<<Json{{"suite",stress_suite},{"self_test",true}}.dump()<<'\n';
        return 0;
    }
    std::string model,path;
    for (int i=1;i<argc;i+=2) {
        require(i+1<argc,"missing argument");
        const std::string key=argv[i];
        if (key=="--model" && model.empty()) model=argv[i+1];
        else if (key=="--ranges" && path.empty()) path=argv[i+1];
        else throw std::invalid_argument("unexpected argument "+key);
    }
    require(!model.empty() && !path.empty(),"--model FILE --ranges FILE required");
    std::ifstream stream(path);
    const auto inputs=Json::parse(stream);
    require(inputs.is_array() && !inputs.empty(),"no cases");
    River net(model,2);
    std::set<std::string> ids;
    Json cases=Json::array();
    for (const auto& fixture:inputs) {
        const auto id=fixture.at("id").get<std::string>();
        require(ids.insert(id).second,"duplicate case");
        cases.push_back(stress_root(fixture,net));
        std::cerr<<"stress "<<cases.size()<<" "<<id<<'\n';
    }
    std::cout<<Json{{"suite",stress_suite},{"self_test",true},{"cases",cases},
                   {"seat_order",{"BTN","BB"}},{"offline_budget_ms",stress_ms},
                   {"scope","Net BB conditional on root. Scripted actions only on river. Losses vs swapping fold/call mass, holding raises fixed."}}.dump(2)<<'\n';
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
