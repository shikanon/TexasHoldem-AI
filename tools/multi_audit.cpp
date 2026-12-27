// HU100 1.6.0. Fixed public roots, true bet geometry, single attacking seat.
// Out-of-menu script probabilities are used only for scoring, never selection.
#define HU_PLAN_AUDIT
#include "mix_audit.cpp"
#include "../src/arena.cpp"
#include "hu/multi_range.hpp"
#include "hu/opening_guard.hpp"

namespace {
constexpr int sample_count=16;
struct Root {
    int deal, defender;
    State state;
    Json missing;

    Json public_data() const {
        auto row=encode(state);
        row.update(Json{{"deal",deal},{"defender",defender},{"pot_bb",state.pot()/100.},
                        {"outside",missing}});
        return row;
    }
};

std::optional<Root> eligible(River& net,const Json& row,int defender,uint64_t seed) {
    const auto& h=row.at("new").at(defender);
    require(h.at("seat")==defender,"wrong orientation");
    int deal=row.at("index");
    auto board=Deal::from_seed(derive(derive(seed,deal),0)).board;
    State s;
    for (const auto& t:h.at("actions")) {
        if (s.terminal || s.street==3) break;
        advance(s,parse_action(t.get<std::string>()),board);
    }
    if (s.terminal || s.street!=3 || !s.stack[0] || !s.stack[1]) return std::nullopt;
    require(s.actor==1 && s.button==0 && !s.bet[0] && !s.bet[1],"bad public root");
    // All River amounts are determined by the state. A canonical public
    // unblocked hand suffices for membership. Do not inspect actual hole cards.
    State at;
    Json missing;
    for (auto e:s.history) {
        if (e.action.kind==Kind::Raise) {
            int j=0;
            while (blocked(hand_of(j),at.board)) ++j;
            int x=e.action.to,lo=0,hi=at.max_to();
            bool found=false;
            for (auto c:net.predict(at,hand_of(j))) if (c.action.kind==Kind::Raise) {
                int t=c.action.to;
                if (t<x) lo=std::max(lo,t);
                if (t>x) hi=std::min(hi,t);
                found|=(t==x);
            }
            if (!found) {
                require(defender==1 && at.actor==0,"unexpected nonnative action");
                if (!missing.is_null() || !lo || hi==at.max_to()) return std::nullopt;
                missing={{"street",at.street},{"index",at.history.size()},{"amounts",{lo,x,hi}}};
            }
        }
        advance(at,e.action,s.board);
    }
    require(at==s,"replay mismatch");
    if (defender==1 && missing.is_null()) return std::nullopt;
    return Root{deal,defender,std::move(s),missing};
}

std::vector<Root> select_roots(River& net,const char* log,bool script) {
    std::ifstream f(log);
    Json h; f>>h;
    require(h.at("seed")== (script?"72402863103":"527193480011") &&
            h.at("offset")==0 && h.at("deals")==1024 && h.at("threads")==2 &&
            h.at("opponent")== (script?"maniac":"river") && h.at("mode")=="base" &&
            h.at("rules")=="HU100-50-100-0-0-v1","unexpected panel");
    auto seed=std::stoull(h.at("seed").get<std::string>());
    std::vector<Root> roots;
    for (int i=0;i<1024;++i) {
        Json row; f>>row;
        require(row.at("index")==i,"wrong deal order");
        if (auto q=eligible(net,row,int(script),seed)) roots.push_back(std::move(*q));
    }
    Json end; f>>end;
    require(end.at("new_stats").at("emergencies")==0 && roots.size()>=sample_count,
            "emergency or insufficient roots");
    return roots;
}

struct Inputs {
    MultiRange multi;
    Ranges linear,trial,truth;
};
Inputs replay_ranges(const PublicTables& tables,const Root& q) {
    Inputs z;
    const State& root=q.state;
    State s;
    int off=0;
    for (auto& r:z.linear) r.fill(1.);
    for (auto e:root.history) {
        const auto& table=tables.get(s);
        z.multi.observe(s,table,e.action);
        off+=condition(z.linear[s.actor],s,table,e.action);
        advance(s,e.action,root.board);
    }
    require(s==root && off==int(!q.missing.is_null()),"missing size mismatch");
    for (auto& r:z.linear) normalize(r,root.board);
    z.trial=z.multi.finish(root,q.defender,budget);
    for (int j=0;j<1326;++j)
        require(std::abs(z.trial[q.defender][j]-z.linear[q.defender][j])<1e-10,
                "defending reach changed");
    z.truth=z.linear;
    // Reconstruct the attacker's actual pre-river reach after selection.
    // Its river actions are unrestricted within the common wide tree.
    if (!q.missing.is_null()) {
        s=State{};
        Range& r=z.truth[0];
        r.fill(1.);
        for (auto e:root.history) {
            if (s.actor==0) {
                for (int i=0;i<1326;++i) {
                    Hand h=hand_of(i);
                    if (!blocked(h,s.board)) r[i]*=prob(scripted("maniac",s,h),e.action);
                }
                normalize(r,s.board);
            }
            advance(s,e.action,root.board);
        }
        normalize(r,root.board);
    }
    return z;
}

// Export the solver's full plan to the direct pair enumerator. No size
// projection is permitted here, including at zero-reach public branches.
void export_tables(const RiverPlan& plan,const State& s,int left,std::vector<int>& path,
                   std::map<std::string,PolicyTable>& out) {
    if (s.terminal) return;
    out.emplace(encode(s).dump(),plan.tables.at(path));
    for (auto a:menu(s,left,true)) {
        State child=s;
        child.act(a);
        path.push_back(a.to);
        export_tables(plan,child,left-(a.kind==Kind::Raise),path,out);
        path.pop_back();
    }
}

double joint_tv(const Audit& audit,int p,const Range& estimated) {
    double denom=0, tv=0;
    Range compatible{};
    for (int i:audit.ids) {
        for (auto e:audit.pairs[i]) compatible[i]+=audit.weights[1-p][e.other];
        denom+=compatible[i]*estimated[i];
    }
    require(denom>0,"incompatible estimate");
    for (int i:audit.ids)
        tv+=compatible[i]*std::abs(estimated[i]/denom-audit.weights[p][i]/audit.mass);
    return .5*tv;
}

Json evaluate_plan(Audit& audit,const Ranges& ranges,const PolicyTable& opening,int attack) {
    const auto& s=audit.root;
    auto plan=solve_river_plan(s,ranges,budget,3200,.10,true);
    const auto& ref=plan.root;
    require(ref.status=="ok" && ref.error_pct<=.10,"offline plan failed");
    // Only the BTN defense can face an immediate opening jam. On other
    // paths robust uses the same root solve without changing a single table.
    OpeningGuard g{};
    if (attack==s.actor) {
        g=guard_opening(s,ranges,opening,plan);
        require(g.bound_pct<=.01 && g.stress_pct<=.10 && ref.error_pct+g.bound_pct<=.30,
                "opening guard failed");
    }
    std::vector<int> path;
    std::map<std::string,PolicyTable> prepared;
    export_tables(plan,s,2,path,prepared);
    require(prepared.size()==plan.tables.size(),"unvisited plan tables");
    auto tree=audit.build(s,2,nullptr,&prepared,true);
    require(audit.mapped==0,"solver bet was projected");
    const auto evaluated=audit.score(tree,Policy::Model);
    double original=std::inner_product(audit.weights[attack].begin(),audit.weights[attack].end(),
                                      ref.br_cfv[attack].begin(),0.)/audit.mass;
    if (!g.mix) near(evaluated.br[attack],original);
    else {
        // The nominal guard certificate only applies to the solve priors.
        const auto direct=audit.walk(tree,attack,ranges[1-attack],Policy::Model);
        double nominal=std::inner_product(ranges[attack].begin(),ranges[attack].end(),
                                          direct.br.begin(),0.)/ref.compatible_mass;
        require(50.*(nominal-ref.br_ev[attack])/s.pot()<=g.bound_pct+eps,
                "guard exceeded solver-prior bound");
    }
    return {{"br_bb",evaluated.br[attack]/100.},{"pre_guard_br_bb",original/100.},
            {"joint_tv",joint_tv(audit,attack,ranges[attack])},{"solve_gap_pct",ref.error_pct},
            {"iterations",ref.iterations},{"guard_mix",g.mix},{"guard_bound_pct",g.bound_pct}};
}

Json score_root(PublicTables& tables,const Root& q) {
    const auto& s=q.state;
    tables.prepare(s,2,true);
    auto z=replay_ranges(tables,q);
    int p=1-q.defender;
    Audit audit(s,z.truth);
    auto ref=solve(s,z.truth,budget,3200,.10,true);
    require(ref.status=="ok" && ref.error_pct<=.10,"reference solve failed");
    near(audit.mass,ref.compatible_mass);
    Json linear=evaluate_plan(audit,z.linear,tables.get(s),p);
    Json multi=evaluate_plan(audit,z.trial,tables.get(s),p);
    const bool script=!q.missing.is_null();
    double old=linear.at("br_bb");
    if (script) {
        auto base=audit.build(s,2,nullptr,&tables.tables,true);
        old=audit.score(base,Policy::Model).br[p]/100.;
    }
    auto row=q.public_data();
    row.update(Json{{"selected",z.multi.selected},{"pressure_minus_nominal_pp",z.multi.delta_pct},
                    {"multi",multi},{"linear",linear},{"old_br_bb",old},
                    {"old_source",script?"projected_model":"robust"},
                    {"value_bounds_bb",{-ref.br_ev[1-p]/100.,ref.br_ev[p]/100.}}});
    return row;
}
}

int main(int argc,char** argv) try {
    if (argc==2 && std::string_view(argv[1])=="--self-test") {
        self_test();
        auto x=restricted(Outcome{{200.,-150.},{0.,0.}},1000);
        near(x.at("exploitability_pct").get<double>(),2.5);
        std::cout<<"Independent pair enumeration passed\n";
        return 0;
    }
    bool selection=argc==5 && std::string_view(argv[4])=="--selection";
    require(argc==4 || selection,"expected MODEL LOG river|maniac [--selection]");
    bool script=std::string_view(argv[3])=="maniac";
    require(script || std::string_view(argv[3])=="river","unsupported panel");
    PublicTables tables(argv[1]);
    auto roots=select_roots(tables.net,argv[2],script);
    std::cout<<Json{{"panel",argv[3]},{"count",sample_count},{"eligible",roots.size()}}.dump()<<std::endl;
    for (int i=0;i<sample_count;++i)
        std::cout<<(selection?roots[i].public_data():score_root(tables,roots[i])).dump()<<std::endl;
    return 0;
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
