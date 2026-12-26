// Offline only. Let the best responder use sizes absent from every initial
// solve, including after our own bet. Keep the actual public prefix intact.
#define HU_PLAN_AUDIT
#include "mix_audit.cpp"
#include "hu/river_strategy.hpp"

namespace {
constexpr auto expanded_suite="hu100-expanded-audit-v1";

struct Reach {
    // A seat can face an attack even when the *other* seat's fixed policy
    // never plays it. Skip only our own structurally impossible continuations.
    std::array<bool,2> possible{true,true};
    std::array<bool,2> abandoned{};
    std::array<PlanSession,2> sessions;
    bool off_menu=false;
};

struct Installation {
    const Audit& audit;
    int budget_ms=budget;
    int scheduled=0, adopted=0, extended=0, fallback=0, unreachable=0;
    int reused=0, extensions=0, locked=0, challenged=0;
    std::map<std::string,int> statuses{};
    double root_tv=0;
    Json exceptions=Json::array();
    OpeningGuard guard{};
    double jam_gap_pct=-1;

    // Compare all earlier distributions of the acting player at once, not
    // simply the probability assigned to the particular observed action.
    void check_locks(const State& s,const PlanSession& before,const PlanSession& after) {
        std::vector<int> path;
        int count=0;
        for (size_t i=audit.root.history.size();i<s.history.size();++i) {
            const auto& e=s.history[i];
            if (e.seat==s.actor) {
                const auto* a=before.table(path);
                const auto* b=after.table(path);
                require(a && b && a->size()==1326 && b->size()==1326,"missing earlier public policy");
                for (int j:audit.ids) {
                    const auto& old=(*a)[j];
                    const auto& now=(*b)[j];
                    require(old.size()==now.size(),"earlier public menu changed");
                    for (size_t k=0;k<old.size();++k)
                        require(old[k].action==now[k].action && std::abs(old[k].prob-now[k].prob)<1e-10,
                                "earlier policy changed during extension");
                }
                ++count;
            }
            path.push_back(e.action.to);
        }
        require(count==after.locked,"unexpected lock count");
        locked+=count;
    }

    void install(Tree& live,Tree& fixed,const State& s,int left,Reach& reach) {
        if (s.terminal || !reach.possible[s.actor]) {
            if (s.terminal) return;
            ++unreachable;
        } else {
            ++scheduled;
            if (reach.off_menu) ++challenged;
            auto& session=reach.sessions[s.actor];
            const auto prior=session;
            // The controller never retries within a hand after a failed
            // earlier decision by this seat. Sibling branches stay isolated.
            const auto* table=reach.abandoned[s.actor] ? nullptr :
                session.choose(audit.root,audit.weights,s,budget_ms);
            const auto status=reach.abandoned[s.actor] ? "plan_abandoned" : session.status;
            ++statuses[status];
            if (!table) {
                reach.abandoned[s.actor]=true;
                ++fallback;
                exceptions.push_back({{"actions",encode(s).at("actions")},{"seat",s.actor},
                                      {"off_menu",reach.off_menu},{"status",status}});
            } else {
                require(session.status=="ok" && session.gap_pct>=0 && session.gap_pct<=.3 &&
                        table->size()==1326,"uncertified plan");
                ++adopted;
                if (s.history.size()==audit.root.history.size()+1 && !s.stack[1-s.actor]) {
                    guard=session.guard();
                    jam_gap_pct=session.gap_pct;
                }
                reused+=session.reused;
                extended+=session.extended;
                if (session.extended && !session.reused) {
                    ++extensions;
                    check_locks(s,prior,session);
                }
                const auto active=menu(s,left,true);
                const auto outer=menu(s,left,true,true);
                std::vector<size_t> position;
                for (const auto a:active) {
                    const auto k=project(a,outer);
                    require(outer[k]==a,"missing plan action");
                    position.push_back(k);
                }
                live.policy.assign(outer.size(),Range{});
                for (int i:audit.ids) {
                    const auto& d=table->at(i);
                    check_policy(s,d);
                    require(d.size()==active.size(),"unexpected plan action count");
                    for (size_t k=0;k<active.size();++k) {
                        require(d[k].action==active[k],"unexpected plan amount");
                        live.policy[position[k]][i]=d[k].prob;
                    }
                    if (s==audit.root) {
                        // Mean root TV under compatible private deals.
                        double tv=0,mass=0;
                        for (size_t k=0;k<outer.size();++k)
                            tv+=std::abs(live.policy[k][i]-fixed.policy[k][i]);
                        for (auto e:audit.pairs[i]) mass+=audit.weights[1-s.actor][e.other];
                        root_tv+=.5*tv*audit.weights[s.actor][i]*mass/audit.mass;
                    }
                }
                // The static ablation uses the exact same policy up to the
                // first extra opponent size, then River v3 for that subtree.
                if (!reach.off_menu) fixed.policy=live.policy;
            }
        }
        const auto outer=menu(s,left,true,true),active=menu(s,left,true);
        for (size_t k=0;k<outer.size();++k) {
            auto child=s;
            child.act(outer[k]);
            if (child.terminal) continue;
            // Fork both sessions. No observations from a sibling action
            // may change a different branch's plan or prior commitments.
            auto next=reach;
            next.off_menu|=std::find(active.begin(),active.end(),outer[k])==active.end();
            const auto& col=live.policy.at(k);
            if (std::none_of(audit.ids.begin(),audit.ids.end(),[&](int i){return col[i]>0;}))
                next.possible[s.actor]=false;
            install(live.children.at(k),fixed.children.at(k),child,
                    left-(outer[k].kind==Kind::Raise),next);
        }
    }
};

// Independent conditional regret against River opening all-in. Integrate
// the attacker's hidden hand before maximizing for each defender combo.
// Use the native jam probability, never a projected nearby raise.
Json opening_loss(const Audit& audit,const PolicyTable& network,const Tree& old,const Tree& live) {
    const auto& s=audit.root;
    const Action jam{Kind::Raise,s.max_to()};
    const auto& a=old.children.back().policy;
    const auto& b=live.children.back().policy;
    require(a.size()==2 && b.size()==2,"invalid jam response");
    double weight=0,before=0,after=0;
    Range shove{};
    for (int j:audit.ids) shove[j]=audit.weights[s.actor][j]*prob(network[j],jam);
    for (int i:audit.ids) {
        double gain=0,mass=0;
        for (auto [j,sign]:audit.pairs[i]) {
            gain+=shove[j]*(s.pot()*.5+s.initial*sign);
            mass+=shove[j];
        }
        const double w=audit.weights[1-s.actor][i];
        weight+=w*mass;
        before+=w*(std::max(0.,gain)-gain*a[1][i]);
        after+=w*(std::max(0.,gain)-gain*b[1][i]);
    }
    return {{"frequency",weight/audit.mass},
            {"old_bb_per_root",before/(100*audit.mass)},{"new_bb_per_root",after/(100*audit.mass)}};
}

Json evaluate_expanded(const Json& fixture,PublicTables& tables,bool robust) {
    const State s=decode(fixture);
    require(fixture.value("native_reach",false) && !fixture.contains("ranges") &&
            s.initial==10000 && s.street==3 && !s.terminal && !s.button &&
            s.actor==1 && !s.bet[0] && !s.bet[1] &&
            std::none_of(s.history.begin(),s.history.end(),[](const Event& e){return e.street==3;}),
            "expected an unacted HU100 river");
    tables.prepare(s,2,true,true);
    Ranges ranges;
    for (auto& r:ranges) r.fill(1.);
    auto p=State::start(s.button);
    for (const auto& e:s.history) {
        require(!condition(ranges[p.actor],p,tables.get(p),e.action),"off-menu pre-river action");
        advance(p,e.action,s.board);
    }
    for (auto& r:ranges) normalize(r,s.board);
    Audit audit(s,ranges);
    const auto model=audit.build(s,2,nullptr,&tables.tables,true,true);
    const auto base=audit.score(model,Policy::Model);
    auto old=model;
    int old_adopted=0;
    if (robust) {
        auto unused=model;
        Reach prior;
        Installation reference{audit};
        reference.install(old,unused,s,2,prior);
        require(!reference.fallback,"incomplete 1.4.0 reference");
        old_adopted=reference.adopted;
    } else {
        DefenseAudit previous{tables.net,{},Json::array(),&tables.tables};
        previous.apply(old,s,2,true);
        for (const auto& row:previous.nodes) {
            require(row.at("status")!="timeout","incomplete old reference");
            old_adopted+=row.at("status")=="ok";
        }
    }
    const auto before=old_adopted ? audit.score(old,Policy::Model) : base;
    auto fixed=model,live=model;
    Reach reach;
    if (robust) for (auto& session:reach.sessions) {
        session=PlanSession(true);
        session.set_opening(tables.get(s));
    }
    Installation options{audit};
    options.install(live,fixed,s,2,reach);
    require(options.scheduled+options.unreachable==audit.decisions &&
            options.adopted+options.fallback==options.scheduled,"incomplete public plan");
    const auto revised=audit.score(live,Policy::Model);
    const auto ablation=audit.score(fixed,Policy::Model);
    if (!options.fallback)
        for (int i:{0,1}) near(revised.fixed[i],ablation.fixed[i]);
    Json counts={{"scheduled",options.scheduled},{"adopted",options.adopted},
                 {"unreachable",options.unreachable},{"fallback",options.fallback},
                 {"extended",options.extended},{"extension_solves",options.extensions},
                 {"locked",options.locked},{"reused",options.reused},{"challenged",options.challenged},
                 {"old_adopted",old_adopted},{"statuses",options.statuses}};
    auto jam=opening_loss(audit,tables.get(s),old,live);
    jam.update({{"mix",options.guard.mix},{"bound_pct",options.guard.bound_pct},
                {"stress_pct",options.guard.stress_pct},{"gap_pct",options.jam_gap_pct}});
    return {{"opening",jam},{"id",fixture.at("id")},{"public",encode(s)},{"pot_bb",s.pot()/100.},
            {"public_decisions",audit.decisions},{"compatible_mass",audit.mass},
            {"compatible_hand_pairs",audit.compatible},{"mean_mapped_mass",audit.mapped/audit.queried},
            {"model",restricted(base,s.pot())},{"old",restricted(before,s.pot())},
            {"static",restricted(ablation,s.pot())},{"new",restricted(revised,s.pot())},
            {"counts",counts},{"root_tv",options.root_tv},{"exceptions",options.exceptions}};
}

void test_expanded() {
    self_test();
    auto s=decode({{"board","2c3d7s8hQd"},{"actions",{"r500","c","x","x","x","x"}}});
    const auto expect=[](const State& s,int left,std::vector<int> amounts) {
        const auto expanded=menu(s,left,true,true);
        std::vector<int> got;
        for (auto a:expanded) {
            require(s.legal(a),"illegal attack");
            if (a.kind==Kind::Raise) got.push_back(a.to);
        }
        require(got==amounts,"wrong attack menu");
        for (auto a:menu(s,left,true))
            require(expanded.at(project(a,expanded))==a,"lost original action");
    };
    expect(s,2,{333,750,1250,9500});
    // Force a first-query failure for each seat on every public branch.
    // Only the root and its direct children should attempt a solve.
    Ranges w{};
    w[0][combo(card("Ad"),card("As"))]=1;
    w[1][combo(card("Jd"),card("Jc"))]=1;
    Audit audit(s,w);
    auto live=audit.build(s,2,nullptr,nullptr,true,true);
    auto uniform=[](auto& self,Tree& n)->void {
        if (n.actor<0) return;
        n.policy.resize(n.children.size());
        for (auto& row:n.policy) row.fill(1./n.children.size());
        for (auto& c:n.children) self(self,c);
    };
    uniform(uniform,live);
    auto fixed=live;
    Reach reach;
    Installation failed{audit,0};
    failed.install(live,fixed,s,2,reach);
    require(failed.fallback==audit.decisions && failed.statuses.at("timeout")==6 &&
            failed.statuses.at("plan_abandoned")==audit.decisions-6,"unexpected retry after failure");
    for (int p:{0,1})
        near(audit.score(live,Policy::Model).br[p],audit.score(fixed,Policy::Model).br[p]);
    s.act({Kind::Raise,1250});
    expect(s,1,{2500,3350,9500});
    s.act({Kind::Raise,2500});
    expect(s,0,{9500});
    s.act({Kind::Raise,9500});
    expect(s,-1,{});
}
} // namespace

int main(int argc,char** argv) try {
    test_expanded();
    if (argc==2 && std::string(argv[1])=="--self-test") {
        std::cout<<Json{{"suite",expanded_suite},{"self_test",true}}.dump()<<'\n';
        return 0;
    }
    std::string model,ranges,mode;
    for (int i=1;i<argc;i+=2) {
        require(i+1<argc,"missing argument");
        std::string key=argv[i];
        if (key=="--ranges" && ranges.empty()) ranges=argv[i+1];
        else if (key=="--model" && model.empty()) model=argv[i+1];
        else if (key=="--mode" && mode.empty()) mode=argv[i+1];
        else throw std::invalid_argument("unknown option "+key);
    }
    require(!model.empty() && !ranges.empty(),"--model FILE --ranges FILE required");
    if (mode.empty()) mode="plan";
    require(mode=="plan" || mode=="robust","unknown mode");
    const bool robust=mode=="robust";
    PublicTables tables(model);
    std::ifstream in(ranges);
    const auto fixtures=Json::parse(in);
    require(fixtures.is_array() && !fixtures.empty(),"expected a nonempty panel");
    Json rows=Json::array();
    std::set<std::string> ids;
    for (const auto& fixture:fixtures) {
        auto id=fixture.at("id").get<std::string>();
        require(!id.empty() && ids.insert(id).second,"empty or duplicate ID");
        rows.push_back(evaluate_expanded(fixture,tables,robust));
        std::cerr<<"expanded BR "<<rows.size()<<" "<<id<<'\n';
    }
    Json report={{"mode",mode},{"suite",expanded_suite},{"self_test",true},{"cases",std::move(rows)},
                 {"scope","Offline complete public prefixes. Independent restricted BTN and BB best responses."},
                 {"attack","Add 125% pot opening and 30% raise to 1/3, 75%, 60% raise and jam. Two nonjam sizes."},
                 {"projection","Native plans, nearest-amount River v3 with lower ties."},
                 {"old",robust?"hu100-v1.4.0":"hu100-v1.3.1"},
                 {"static","Revert to River v3 from the first extra size."},
                 {"inference_lanes",lanes},{"batch",batch},{"budget_ms",budget},{"iterations",robust?3200:iterations}};
    std::cout<<report.dump(2)<<'\n';
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
