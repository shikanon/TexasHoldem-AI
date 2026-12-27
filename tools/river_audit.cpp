// Offline restricted river games. Seat 0 = BTN, seat 1 = BB. Direct compatible
// hand-pair enumeration is independent of the DCFR solver's sorted rank sweeps.
// Neither private cards nor ranges are sampled. These are local, not full-game,
// best responses. All amounts are chips until explicitly converted for output.
#include "hu/decision.hpp"
#include "hu/range.hpp"
#include "hu/river.hpp"
#include "hu/solver.hpp"

#include <algorithm>
#include <fstream>
#include <iostream>
#include <map>
#include <numeric>
#include <set>

namespace {
using namespace hu;
using Pair = std::array<double,2>;
constexpr int iterations = 1600;
constexpr double eps = 1e-6;
constexpr const char* suite = "hu100-river-6-v1";

void require(bool condition, const std::string& reason) {
    if (!condition) throw std::runtime_error(reason);
}
void near(double a,double b) {
    require(std::abs(a-b) <= eps, "analytic or consistency check failed");
}

// Independently reconstruct the narrow or wide river action tree in src/solver.cpp.
// A raise consumes one size. Jam remains available after two sized bets.
std::vector<Action> menu(const State& s, int left, bool wide=false, bool expanded=false) {
    std::vector<Action> actions;
    if (s.call()) actions.push_back({Kind::Fold});
    actions.push_back({s.call()?Kind::Call:Kind::Check});
    Action jam{Kind::Raise, s.max_to()};
    if (s.legal(jam)) {
        if (left > 0) {
            auto size=[&](double fraction) {
                int amount=s.bet[1-s.actor]+int(std::lround((s.pot()+s.call())*fraction));
                Action a{Kind::Raise,std::clamp(amount,s.min_to(),s.max_to())};
                if (a!=jam && a!=actions.back()) actions.push_back(a);
            };
            // Independent attack sizes, never added to the solver's initial tree.
            // Keep sorted order after clamping, including short effective stacks.
            if ((wide || expanded) && !s.call()) size(1./3);
            if (expanded && s.call()) size(.30);
            size(s.call()?.6:.75);
            if (expanded && !s.call()) size(1.25);
        }
        actions.push_back(jam);
    }
    return actions;
}

size_t project(Action a, const std::vector<Action>& acts) {
    size_t best = acts.size();
    for (size_t i=0;i<acts.size();++i) {
        if (a == acts[i]) return i;
        // Sorted sizes. Keep the lower amount in a tie.
        if (a.kind==Kind::Raise && acts[i].kind==Kind::Raise &&
            (best==acts.size() || std::abs(a.to-acts[i].to)<std::abs(a.to-acts[best].to))) best=i;
    }
    require(best<acts.size(),"unrepresentable legal action");
    return best;
}

struct Tree {
    int actor=-1, folded=-1, stake=0;
    std::vector<Tree> children;
    std::vector<Range> policy;
};
struct Payoff {
    Range br{}, fixed{};
};
struct Outcome {
    Pair br{}, fixed{};
};
enum class Policy { Model, CheckFold, CheckCall };

struct Audit {
    State root;
    Ranges weights;
    std::vector<int> ids;
    // Each entry is -1/0/+1 from the private hand in the current row.
    // Omit incompatible pairs entirely, including when evaluating folds.
    struct Entry { int other, sign; };
    std::vector<std::vector<Entry>> pairs{1326};
    double mass=0;
    size_t compatible=0;
    int decisions=0;
    double mapped=0, queried=0;

    Audit(const State& s, Ranges ranges):root(s),weights(std::move(ranges)) {
        s.validate();
        require(s.street==3 && !s.terminal && s.button==0,"expected live BTN=0 river");
        for (auto& r:weights) {
            for (int i=0;i<1326;++i) {
                require(r[i]>=0 && std::isfinite(r[i]),"invalid private reach");
                require(!blocked(hand_of(i),s.board) || r[i]==0,"board-blocked private reach");
            }
            near(std::accumulate(r.begin(),r.end(),0.),1.);
            normalize(r,s.board);
        }
        std::array<int,1326> ranks{};
        for (int i=0;i<1326;++i) {
            if (!weights[0][i] && !weights[1][i]) continue;
            ranks[i]=rank7(hand_of(i),s.board);
            ids.push_back(i);
        }
        std::array<Hand,1326> hole{};
        for (int i:ids) hole[i]=hand_of(i);
        for (int i:ids) {
            pairs[i].reserve(ids.size());
            auto [a,b]=hole[i];
            for (int j:ids) {
                auto [c,d]=hole[j];
                if (a==c || a==d || b==c || b==d) continue;
                pairs[i].push_back({j,(ranks[i]>ranks[j])-(ranks[i]<ranks[j])});
                double w=weights[0][i]*weights[1][j];
                mass+=w;
                compatible+=w>0;
            }
        }
        require(mass>=1e-6 && std::isfinite(mass),"insufficient compatible private mass");
    }

    Tree build(State s, int left, River* net,
               const std::map<std::string,PolicyTable>* prepared=nullptr,bool wide=false,bool expanded=false) {
        Tree n;
        if (s.terminal) {
            n.folded=s.folded;
            n.stake=s.initial-std::max(s.stack[0],s.stack[1]);
            return n;
        }
        ++decisions;
        n.actor=s.actor;
        auto actions=menu(s,left,wide,expanded);
        if (net || prepared) {
            PolicyTable uncached;
            if (!prepared) uncached=net->predict_all(s,128);
            const auto& values=prepared ? prepared->at(encode(s).dump()) : uncached;
            n.policy.resize(actions.size(),Range{});
            for (int i:ids) {
                check_policy(s,values.at(i));
                for (const auto& [a,p]:values[i]) {
                    auto k=project(a,actions);
                    n.policy[k][i]+=p;
                    if (actions[k]!=a) mapped+=p;
                }
                ++queried;
            }
        }
        for (auto a:actions) {
            State child=s;
            child.act(a);
            n.children.push_back(build(child,left-(a.kind==Kind::Raise),net,prepared,wide,expanded));
        }
        return n;
    }

    // reach is strictly the opponent's prior times their own action reach.
    // The responder knows its own hand i, never j. Hidden hands are summed
    // before maximizing over actions. The parallel fixed path checks zero sum.
    Payoff walk(const Tree& n,int player,const Range& reach,Policy strategy) const {
        Payoff result;
        if (n.actor<0) {
            int fold=n.folded==player ? -1:1;
            for (int i:ids) {
                double value=0;
                for (auto [j,sign]:pairs[i]) value+=reach[j]*(n.folded<0?sign:fold);
                result.br[i]=result.fixed[i]=n.stake*value;
            }
            return result;
        }
        const bool responding=n.actor==player;
        // Opening actions begin with check. Facing a bet starts fold, call.
        const int passive = strategy==Policy::CheckCall && n.children[0].folded>=0 ? 1 : 0;
        for (int k=0;k<int(n.children.size());++k) {
            auto probability=[&](int i) {
                return strategy==Policy::Model?n.policy[k][i]:double(k==passive);
            };
            if (responding) {
                auto child=walk(n.children[k],player,reach,strategy);
                for (int i:ids) {
                    result.br[i]=k?std::max(result.br[i],child.br[i]):child.br[i];
                    result.fixed[i]+=probability(i)*child.fixed[i];
                }
            } else {
                if (strategy!=Policy::Model && k!=passive) continue;
                Range next{};
                for (int i:ids) next[i]=reach[i]*probability(i);
                auto child=walk(n.children[k],player,next,strategy);
                for (int i:ids) {
                    result.br[i]+=child.br[i];
                    result.fixed[i]+=child.fixed[i];
                }
            }
        }
        return result;
    }

    Outcome score(const Tree& n,Policy profile) const {
        Outcome result;
        for (int p:{0,1}) {
            auto computed=walk(n,p,weights[1-p],profile);
            for (int i:ids) {
                result.br[p]+=weights[p][i]*computed.br[i];
                result.fixed[p]+=weights[p][i]*computed.fixed[i];
            }
            result.fixed[p]/=mass;
            result.br[p]/=mass;
            require(result.br[p]>=result.fixed[p]-eps && std::abs(result.br[p])<=10000+eps,
                    "invalid best response");
        }
        near(result.fixed[0]+result.fixed[1],0.);
        return result;
    }
};

double exploitability(Pair b, int pot) {
    require(b[0]+b[1]>=-eps,"negative NashConv");
    return 50*std::max(0.,b[0]+b[1])/pot;
}
Pair bb(Pair a) { return {a[0]/100,a[1]/100}; }

Json metrics(const Outcome& o,const Pair& reference,int pot) {
    Json loss=Json::array();
    for (int p:{0,1}) {
        // v*_p lies in [-BR_ref(1-p), BR_ref(p)] by the minimax theorem.
        // Our worst-case value is -BR_model(1-p). Intersect loss with [0,+inf).
        double lo=o.br[1-p]-reference[1-p], hi=o.br[1-p]+reference[p];
        require(hi>=-eps && lo<=hi+eps,"inconsistent game bounds");
        loss.push_back({std::max(0.,lo)/100,std::max(0.,hi)/100});
    }
    return {{"br_bb",bb(o.br)},{"self_play_bb",bb(o.fixed)},{"security_loss_bb_bounds",loss},
            {"exploitability_pct",exploitability(o.br,pot)}};
}

// Enumerate the deployed defense in the benchmark tree. Reconstruct the *native*
// pre-jam ranges from the exact public prefix, not the projected audit menu.
// Other actions retain the existing model projection. The outer BR is computed
// separately over every audit size, not just the local risk guard's actions.
struct DefenseAudit {
    River& net;
    std::map<std::string,PolicyTable> cache;
    Json nodes=Json::array();
    const std::map<std::string,PolicyTable>* prepared=nullptr;

    const PolicyTable& policy(const State& s) {
        auto key=encode(s).dump();
        if (prepared) return prepared->at(key);
        if (!cache.contains(key)) cache.emplace(key,net.predict_all(s,64));
        return cache.at(key);
    }

    void apply(Tree& n, const State& s, int left, bool expanded=false) {
        if (s.terminal) return;
        if (s.stack[1-s.actor]!=0) {
            // When both players have acted, no later first-action jam
            // can trigger the v1.3.1 defense. Preserve legacy diagnostics.
            if (expanded && !first_river_decision(s)) return;
            auto actions=menu(s,left,expanded,expanded);
            for (size_t k=0;k<actions.size();++k) {
                State child=s;
                child.act(actions[k]);
                apply(n.children.at(k),child,left-(actions[k].kind==Kind::Raise),expanded);
            }
            return;
        }
        require(s.call()>0 && n.policy.size()==2,"bad jam response");
        Json row={{"history",encode(s).at("actions")},{"defender",s.actor}};
        State p=State::start(s.button);
        Ranges ranges;
        for(auto& r:ranges) r.fill(1.);
        for(size_t i=0;i+1<s.history.size();++i) {
            auto act=s.history[i].action;
            if(condition(ranges[p.actor],p,policy(p),act)) {
                row["status"]="approximate_history";
                nodes.push_back(row);
                return;
            }
            advance(p,act,s.board);
        }
        for(auto& r:ranges) normalize(r,s.board);
        State checked=p;
        if (!p.call()) checked.act({Kind::Check});
        const PolicyTable empty;
        auto r=solve_jam_defense(p,ranges,policy(s),
            !p.call() && !checked.terminal ? policy(checked) : empty,30000,1600,.3,false,JamPolicy::OpenJam);
        row["status"]=r.status;
        row["gap_pct_pre_jam"]=r.parent.error_pct;
        if (r.status=="ok" || r.status=="risk_rejected") {
            row["fold_before"]=r.baseline.fold_prob;
            row["forced_jam_attacker_bb_before"]=r.baseline.jam_chips/100;
            row["guard_br_attacker_bb_before"]=r.baseline.br_chips/100;
        }
        if(r.status=="ok") {
            for (int i=0;i<1326;++i) if(!blocked(hand_of(i),s.board)) {
                check_policy(s,r.table.at(i));
                n.policy[0][i]=prob(r.table[i],{Kind::Fold});
                n.policy[1][i]=prob(r.table[i],{Kind::Call});
                near(n.policy[0][i]+n.policy[1][i],1.);
            }
            row["fold_after"]=r.candidate.fold_prob;
            row["forced_jam_attacker_bb_after"]=r.candidate.jam_chips/100;
            row["guard_br_attacker_bb_after"]=r.candidate.br_chips/100;
            row["worst_combo_br_increase_bb"]=r.worst_br_increase_chips/100;
            // This is a separate full pair enumeration on the same pre-jam ranges.
            Audit forced(s,ranges);
            near(forced.score(n,Policy::Model).fixed[p.actor],r.candidate.jam_chips);
        }
        nodes.push_back(row);
    }
};

[[maybe_unused]] Json run_case(const Json& fixture, River& net, bool defense) {
    auto state=decode(fixture);
    const auto& ranges=fixture.at("ranges");
    require(ranges.size()==2 && ranges[0].size()==1326 && ranges[1].size()==1326,
            "bad range shape");
    Audit audit(state,ranges.get<Ranges>());
    int left=state.call()?1:2;
    auto tree=audit.build(state,left,&net);
    auto evaluated=audit.score(tree,Policy::Model);
    auto control=audit.score(tree,Policy::CheckFold);
    const auto reference=solve(state,audit.weights,120000,iterations,0,false);
    require(reference.iterations==iterations && reference.status=="iteration_limit","incomplete DCFR");
    near(reference.compatible_mass,audit.mass);
    near(reference.error_pct,exploitability(reference.br_ev,state.pot()));
    auto actions=menu(state,left);
    const auto& actual=reference.table[audit.ids[0]];
    require(actual.size()==actions.size(),"root action count mismatch");
    Json root_actions=Json::array();
    for (size_t i=0;i<actions.size();++i) {
        require(actions[i]==actual[i].action,"root action mismatch");
        root_actions.push_back(token(actions[i]));
    }
    Json result={{"id",fixture.at("id")},{"public",encode(state)},{"pot_bb",state.pot()/100.},
            {"root_actions",root_actions},{"public_decisions",audit.decisions},
            {"compatible_mass",audit.mass},{"compatible_hand_pairs",audit.compatible},
            {"mean_mapped_mass",audit.mapped/audit.queried},
            {"model",metrics(evaluated,reference.br_ev,state.pot())},
            {"control",metrics(control,reference.br_ev,state.pot())},
            {"reference",{{"br_bb",bb(reference.br_ev)},
                          {"exploitability_pct",reference.error_pct},
                          {"btn_game_value_bb_bounds",{-reference.br_ev[1]/100,reference.br_ev[0]/100}}}}};
    if(defense) {
        DefenseAudit substitutions{net,{},Json::array()};
        substitutions.apply(tree,state,left);
        auto revised=audit.score(tree,Policy::Model);
        result["defense"]=metrics(revised,reference.br_ev,state.pot());
        result["jam_responses"]=std::move(substitutions.nodes);
    }
    return result;
}

void self_test() {
    auto root=decode({{"board","2c3d7s8hQd"},{"actions",{"c","x","x","x","x","x"}}});
    auto index=[](const char* h) { auto b=parse_cards(h); return combo(b[0],b[1]); };
    Ranges w{};
    w[0][index("AdAs")]=1;
    w[1][index("JdJc")]=.2;
    w[1][index("QhQs")]=.3;
    w[1][index("AsKh")]=.5;  // impossible against AdAs
    State facing=root;
    facing.act({Kind::Raise,9900});
    Audit audit(facing,w);
    near(audit.mass,.5);
    auto tree=audit.build(facing,1,nullptr);
    auto call=audit.score(tree,Policy::CheckCall);
    // Calling nets .4*100BB-.6*100BB=-20BB. Folding costs 1BB. If the
    // response could see the hidden hand it would incorrectly earn +39.4BB.
    near(call.fixed[0],-2000);
    near(call.br[0],-100);
    near(call.br[1],2000);
    near(exploitability(call.br,facing.pot()),50.*1900/10100);
    auto ref=solve(facing,w,5000,512,0);
    near(ref.br_ev[0],-100);
    require(std::abs(ref.br_ev[1]-100)<.01,"DCFR reference differs from analytic value");
    auto loss=metrics(call,ref.br_ev,facing.pot()).at("security_loss_bb_bounds");
    // The hand-pair sum can yield 1999.9999999999998 chips for a 2000
    // chip payoff. Allow one ULP around the analytical 19 BB test value.
    require(loss[0][0]<=std::nextafter(19.,20.) && loss[0][1]>=std::nextafter(19.,18.),
            "analytic loss outside bounds");
    Audit checks(root,w);
    auto fold=checks.score(checks.build(root,2,nullptr),Policy::CheckFold);
    near(fold.br[0],100);
    near(fold.br[1],100);
    near(exploitability(fold.br,root.pot()),50);
    auto acts=menu(root,2);
    require(project({Kind::Raise,5025},acts)==1,"projection tie must round down");
}
} // namespace

#ifndef HU_MIX_AUDIT
int main(int argc,char** argv) try {
    bool defense=false;
    std::string model, ranges="tests/river_audit_ranges.json";
    if (argc==2 && std::string(argv[1])=="--self-test") {
        self_test();
        std::cout << Json{{"suite",suite},{"self_test",true}}.dump() << '\n';
        return 0;
    }
    for (int i=1;i<argc;i+=2) {
        std::string key=argv[i];
        if (i+1==argc) throw std::invalid_argument("missing option argument");
        if (key=="--model") model=argv[i+1];
        else if (key=="--policy" && std::string(argv[i+1])=="defense") defense=true;
        else if (key=="--ranges") ranges=argv[i+1];
        else throw std::invalid_argument("unknown option "+key);
    }
    require(!model.empty(),"--model FILE required");
    self_test();
    std::ifstream in(ranges);
    auto cases=Json::parse(in);
    require(cases.is_array() && cases.size()==6,"expected six frozen river fixtures");
    River net(model);
    Json rows=Json::array(), summary=Json::object();
    std::set<std::string> ids;
    for (const auto& fixture:cases) {
        require(ids.insert(fixture.at("id").get<std::string>()).second,"duplicate fixture");
        rows.push_back(run_case(fixture,net,defense));
    }
    for (auto label:{"model","control","reference","defense"}) {
        if (!defense && std::string(label)=="defense") continue;
        double sum=0,worst=0;
        for (auto& row:rows) {
            double value=row.at(label).at("exploitability_pct");
            sum+=value;
            worst=std::max(worst,value);
        }
        summary[label]={{"exploitability_pct",sum/rows.size()},{"worst_pct",worst}};
    }
    Json report={{"suite",suite},{"cases",rows},{"summary",summary},{"self_test",true},
                 {"scope","six restricted river games, equal case weights, BTN then BB, no full-game claim"},
                 {"projection","nearest raise-to chips, lower wins ties, checks calls folds unchanged"},
                 {"control_policy","check or fold"},{"dcfr_iterations",iterations},
                 {"reference_ranges_source_sha256","a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf"}};
    if (defense) report["policy_scope"]="offline defense with completed searches; production timeouts evaluated separately";
    std::cout << report.dump(2) << '\n';
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
#endif
