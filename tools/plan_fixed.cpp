// Replay the historical HU100 six-root panel. The fixed conditional reaches
// belong exclusively to the evaluator. A player sees only the public history
// and its own reconstructed ranges at the beginning of the river.
#define HU_PLAN_AUDIT
#include "mix_audit.cpp"
#include "hu/river_strategy.hpp"

namespace {
constexpr auto fixed_suite="hu100-plan-fixed-v1";

struct Prior {
    State root;
    Ranges ranges{};
    bool approximate=false;

    Prior(const State& s,const PublicTables& tables):root(State::start(s.button)) {
        for (auto& r:ranges) r.fill(1.);
        for (const auto& event:s.history) {
            if (event.street==3) break;
            require(event.street==root.street && event.seat==root.actor,"inconsistent public prefix");
            if (!approximate)
                approximate=condition(ranges[root.actor],root,tables.get(root),event.action);
            advance(root,event.action,s.board);
        }
        require(root.street==3 && !root.terminal && !root.bet[0] && !root.bet[1],
                "expected unacted river at end of pre-river prefix");
        if (!approximate) for (auto& r:ranges) normalize(r,s.board);
    }
};

// Sibling bet histories must never share mutable search state. When a player
// reverts to River on this street, that player stays on River in descendants.
struct Branch {
    std::array<PlanSession,2> players;
    std::array<bool,2> abandoned{};
};

struct FixedPlan {
    const Audit& audit;
    const Prior& prior;
    int nodes=0,adopted=0,fallback=0,extended=0,reused=0;
    double mapped=0;
    std::map<std::string,int> statuses{};
    Json exceptions=Json::array();

    void install(Tree& tree,const State& s,int left,Branch& branch) {
        if (s.terminal) return;
        ++nodes;
        const auto actions=menu(s,left);
        require(tree.actor==s.actor && tree.policy.size()==actions.size(),"wrong audit tree");
        auto& session=branch.players[s.actor];
        const PolicyTable* policy=nullptr;
        std::string status;
        if (branch.abandoned[s.actor]) status="plan_abandoned";
        else if (s.history.size()>32) status="history_truncated";
        else if (prior.approximate) status="approximate_history";
        else {
            // choose replays any already observed river actions of this
            // seat, including a prior action outside its own plan.
            policy=session.choose(prior.root,prior.ranges,s,budget);
            status=session.status;
        }
        require(status!="timeout","incomplete offline river solve");
        ++statuses[status];
        if (policy) {
            require(status=="ok" && policy->size()==1326 &&
                    session.gap_pct>=0 && session.gap_pct<=.3,"uncertified plan");
            ++adopted;
            extended+=session.extended;
            reused+=session.reused;
            tree.policy.assign(actions.size(),Range{});
            for (int i:audit.ids) {
                const auto& dist=policy->at(i);
                check_policy(s,dist);
                for (const auto& [a,p]:dist) {
                    const auto k=project(a,actions);
                    tree.policy[k][i]+=p;
                    if (a!=actions[k]) mapped+=p;
                }
                double sum=0;
                for (const auto& col:tree.policy) sum+=col[i];
                near(sum,1.);
            }
        } else {
            // The original model, already projected to this same narrow
            // menu, was installed at every node before this traversal.
            require(!status.empty() && status!="ok","invalid plan fallback");
            ++fallback;
            branch.abandoned[s.actor]=true;
            exceptions.push_back({{"actions",encode(s).at("actions")},{"seat",s.actor},{"status",status}});
        }
        for (size_t k=0;k<actions.size();++k) {
            State child=s;
            child.act(actions[k]);
            if (child.terminal) continue;
            auto next=branch;
            install(tree.children.at(k),child,left-(actions[k].kind==Kind::Raise),next);
        }
    }
};

Json evaluate_fixed(const Json& fixture,PublicTables& tables,bool robust) {
    const auto s=decode(fixture);
    const auto& w=fixture.at("ranges");
    require(s.initial==10000 && w.is_array() && w.size()==2 && w[0].is_array() &&
            w[1].is_array() && w[0].size()==1326 && w[1].size()==1326,
            "bad frozen HU100 ranges");
    Audit audit(s,w.get<Ranges>());
    const int left=s.call()?1:2;
    tables.prepare(s,left);
    const Prior prior(s,tables);
    auto candidate=audit.build(s,left,nullptr,&tables.tables);
    const auto model=audit.score(candidate,Policy::Model);
    auto old=candidate;
    DefenseAudit reference{tables.net,{},Json::array(),&tables.tables};
    reference.apply(old,s,left);
    int old_adopted=0;
    for (const auto& event:reference.nodes) {
        require(event.at("status")!="timeout","incomplete offline defense");
        old_adopted+=event.at("status")=="ok";
    }
    const auto previous=audit.score(old,Policy::Model);
    FixedPlan plan{audit,prior};
    Branch branch;
    if (robust) for (auto& session:branch.players) {
        session=PlanSession(true);
        session.set_opening(tables.get(prior.root));
    }
    plan.install(candidate,s,left,branch);
    require(plan.nodes==audit.decisions && plan.adopted+plan.fallback==plan.nodes,
            "incomplete plan coverage");
    const auto revised=audit.score(candidate,Policy::Model);
    Json counts={{"scheduled",plan.nodes},{"adopted",plan.adopted},{"fallback",plan.fallback},
                 {"extended",plan.extended},{"reused",plan.reused},{"statuses",plan.statuses},
                 {"old_adopted",old_adopted},{"old_scheduled",reference.nodes.size()}};
    return {{"id",fixture.at("id")},{"public",encode(s)},{"pot_bb",s.pot()/100.},
            {"river_start",encode(prior.root)},{"approximate_pre_river",prior.approximate},
            {"prior_river_actions",s.history.size()-prior.root.history.size()},
            {"compatible_mass",audit.mass},{"compatible_hand_pairs",audit.compatible},
            {"mean_mapped_mass",audit.mapped/audit.queried},
            {"plan_mapped_mass_per_adopted_combo",plan.adopted ?
                Json(plan.mapped/(plan.adopted*audit.ids.size())) : Json(nullptr)},
            {"model",restricted(model,s.pot())},{"old",restricted(previous,s.pot())},
            {"new",restricted(revised,s.pot())},{"counts",counts},
            {"exceptions",std::move(plan.exceptions)},{"old_responses",std::move(reference.nodes)}};
}

Json summarize_fixed(const Json& cases) {
    Json summary=Json::object();
    for (auto label:{"model","old","new"}) {
        double sum=0,worst=0;
        for (const auto& row:cases) {
            const double x=row.at(label).at("exploitability_pct");
            sum+=x;
            worst=std::max(worst,x);
        }
        summary[label]={{"exploitability_pct",sum/cases.size()},{"worst_pct",worst}};
    }
    for (auto label:{"model","old"}) {
        int improved=0,worse_seat=0;
        double sum=0,worst=0;
        Json regression=Json::array();
        for (const auto& row:cases) {
            const auto& now=row.at("new");
            const auto& before=row.at(label);
            const double delta=now.at("exploitability_pct").get<double>()-
                               before.at("exploitability_pct").get<double>();
            sum+=delta;
            worst=std::max(worst,delta);
            improved+=delta< -1e-7;
            if (delta>1e-7) regression.push_back(row.at("id"));
            const auto a=now.at("br_bb").get<Pair>(), b=before.at("br_bb").get<Pair>();
            worse_seat+=a[0]>b[0]+1e-7 || a[1]>b[1]+1e-7;
        }
        summary[std::string("vs_")+label]={{"delta_pp",sum/cases.size()},{"improved",improved},
            {"regressed",regression.size()},{"unchanged",cases.size()-regression.size()-improved},
            {"regressions",regression},{"any_seat_worse",worse_seat},{"worst_increase_pp",worst}};
    }
    for (auto name:{"scheduled","adopted","fallback","extended","reused","old_adopted","old_scheduled"}) {
        int n=0;
        for (const auto& row:cases) n+=row.at("counts").at(name).get<int>();
        summary["counts"][name]=n;
    }
    return summary;
}

void fixed_test() {
    self_test();
    const auto s=decode({{"board","2c3d7s8hQd"},{"actions",{"r500","c","x","x","x","x"}}});
    const auto narrow=menu(s,2);
    require(narrow.size()==3 && narrow[1].to==750 && narrow[2].to==9500,
            "narrow menu changed");
    require(project({Kind::Raise,333},narrow)==1 && project({Kind::Raise,5125},narrow)==1,
            "narrow projection changed");
}
} // namespace

int main(int argc,char** argv) try {
    fixed_test();
    if (argc==2 && std::string(argv[1])=="--self-test") {
        std::cout<<Json{{"suite",fixed_suite},{"self_test",true}}.dump()<<'\n';
        return 0;
    }
    std::string model,path,mode;
    for (int i=1;i<argc;i+=2) {
        require(i+1<argc,"missing argument");
        const std::string key=argv[i];
        if (key=="--model" && model.empty()) model=argv[i+1];
        else if (key=="--ranges" && path.empty()) path=argv[i+1];
        else if (key=="--mode" && mode.empty()) mode=argv[i+1];
        else throw std::invalid_argument("unknown or duplicate argument "+key);
    }
    require(!model.empty(),"--model FILE [--ranges FILE] required");
    if (mode.empty()) mode="plan";
    require(mode=="plan" || mode=="robust","unknown mode");
    if (path.empty()) path="tests/river_audit_ranges.json";
    std::ifstream input(path);
    const auto fixtures=Json::parse(input);
    const std::set<std::string> expected{"srp_dry","limped_paired","threebet_flush",
                                         "short_straight","face_bet","face_jam"};
    require(fixtures.is_array() && fixtures.size()==expected.size(),"expected six frozen roots");
    PublicTables tables(model);
    std::set<std::string> ids;
    Json rows=Json::array();
    for (const auto& fixture:fixtures) {
        const auto id=fixture.at("id").get<std::string>();
        require(expected.contains(id) && ids.insert(id).second,"invalid fixture ID");
        rows.push_back(evaluate_fixed(fixture,tables,mode=="robust"));
        std::cerr<<"fixed BR "<<rows.size()<<" "<<id<<'\n';
    }
    const auto summary=summarize_fixed(rows);
    Json report={{"mode",mode},{"suite",fixed_suite},{"self_test",true},{"cases",std::move(rows)},
                 {"summary",summary},{"versions",{{"model","hu100-v1"},{"old","hu100-v1.3.1"},{"new",mode}}},
                 {"scope","Fixed conditional river roots, equal weights, completed offline solves. BR in BB, BTN then BB."},
                 {"ranges","Fixed fixture weights for BR. Independent native pre-river reach for plan decisions."},
                 {"projection","Original narrow menu, nearest raise-to chips, lower amount wins ties."},
                 {"inference_lanes",lanes},{"batch",batch},{"budget_ms",budget},{"iterations",mode=="robust"?3200:iterations}};
    std::cout<<report.dump(2)<<'\n';
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
