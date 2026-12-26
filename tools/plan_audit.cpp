// Offline public river plans. Evaluate a narrow plan on its original tree and
// again against an opponent who can introduce a smaller bet on either seat.
#define HU_PLAN_AUDIT
#include "mix_audit.cpp"
#include <chrono>

namespace {
constexpr auto plan_suite="hu100-plan-audit-v1";
constexpr double target=.3;

// Wide contains every narrow action, including the same rounded raise-to.
// Reuse the defenses computed for native public histories on both trees.
// Only the final call/fold distributions may be copied across menus.
void copy_jams(const State& s,int left,Tree& narrow,const Tree& wide) {
    if (s.terminal) return;
    if (!s.stack[1-s.actor]) {
        require(narrow.policy.size()==2 && wide.policy.size()==2,"bad jam subtree");
        narrow.policy=wide.policy;
        return;
    }
    const auto small=menu(s,left),large=menu(s,left,true);
    for (size_t k=0;k<small.size();++k) {
        size_t j=project(small[k],large);
        require(large[j]==small[k],"wide menu lost a bet");
        auto child=s;
        child.act(small[k]);
        copy_jams(child,left-(small[k].kind==Kind::Raise),narrow.children.at(k),wide.children.at(j));
    }
}

// Overwrite precisely the plan's public histories. Extra actions receive
// zero *policy* probability, but remain available to the maximizing player.
// Their entire continuation keeps the pre-installed River v3 projection.
size_t install(Tree& n,const State& s,int left,const Audit& audit,const RiverPlan& plan,
               bool source_wide,bool test_wide,std::vector<int>& prefix) {
    if (s.terminal) return 0;
    const auto original=menu(s,left,source_wide),outer=menu(s,left,test_wide);
    const auto& values=plan.tables.at(prefix);
    require(values.size()==1326 && n.actor==s.actor && n.children.size()==outer.size(),
            "plan and evaluation tree disagree");
    n.policy.assign(outer.size(),Range{});
    std::vector<size_t> indices;
    for (auto a:original) {
        size_t j=project(a,outer);
        require(outer[j]==a,"plan action missing from evaluation menu");
        indices.push_back(j);
    }
    for (int i:audit.ids) {
        const auto& d=values[i];
        check_policy(s,d);
        require(d.size()==original.size(),"incomplete plan menu");
        for (size_t k=0;k<d.size();++k) {
            require(d[k].action==original[k],"plan bet rounding or order differs");
            n.policy[indices[k]][i]=d[k].prob;
        }
    }
    size_t visited=1;
    for (size_t k=0;k<original.size();++k) {
        auto a=original[k];
        auto child=s;
        child.act(a);
        if (child.terminal) continue;
        require(a.kind==Kind::Check || a.kind==Kind::Raise,"unexpected live river continuation");
        prefix.push_back(a.kind==Kind::Raise?a.to:0);
        visited+=install(n.children.at(indices[k]),child,left-(a.kind==Kind::Raise),
                         audit,plan,source_wide,test_wide,prefix);
        prefix.pop_back();
    }
    return visited;
}

Outcome plan_score(const Audit& audit,Tree tree,const RiverPlan& plan,bool source_wide,bool test_wide) {
    std::vector<int> prefix;
    auto count=install(tree,audit.root,2,audit,plan,source_wide,test_wide,prefix);
    require(count==plan.tables.size(),"unvisited plan nodes");
    auto result=audit.score(tree,Policy::Model);
    near(audit.mass,plan.root.compatible_mass);
    if (source_wide==test_wide) {
        for (int p:{0,1}) near(result.br[p],plan.root.br_ev[p]);
        near(exploitability(result.br,audit.root.pot()),plan.root.error_pct);
    } else {
        // The wider best responder can always ignore the added option.
        for (int p:{0,1})
            require(result.br[p]+eps>=plan.root.br_ev[p],"wider best response decreased");
    }
    return result;
}

void evaluate_plan(const Audit& audit,bool wide,const Tree& native,const Tree& expanded,Json& row) {
    const auto& s=audit.root;
    auto& output=row[wide?"wide":"narrow"];
    auto start=std::chrono::steady_clock::now();
    const auto plan=solve_river_plan(s,audit.weights,budget,iterations,target,wide);
    double ms=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count();
    const auto& r=plan.root;
    const bool adopted=r.status=="ok";
    require(adopted || r.status=="iteration_limit" || r.status=="timeout","unexpected solver status");
    require(!adopted || (r.error_pct>=0 && r.error_pct<=target),"uncertified plan");
    output["solve"]={{"status",r.status},{"iterations",r.iterations},{"elapsed_ms",ms},
                     {"error_pct",r.error_pct},{"adopted",adopted},{"tables",plan.tables.size()},
                     {"br_bb",r.error_pct<0?Json(nullptr):Json(bb(r.br_ev))}};
    // Always cross-check a complete export, even if it missed the target.
    // Unaccepted plans revert to River at the root of the evaluated tree.
    output["plan"]=output.at("model");
    if (!wide) row["wide"]["transfer"]=row["wide"].at("model");
    if (r.status=="timeout") {
        require(plan.tables.empty(),"partial timeout export");
        return;
    }
    auto score=plan_score(audit,native,plan,wide,wide);
    if (adopted) {
        output["plan"]=restricted(score,s.pot());
        if (!wide) {
            auto transfer=plan_score(audit,expanded,plan,false,true);
            for (int p:{0,1}) near(transfer.fixed[p],score.fixed[p]);
            row["wide"]["transfer"]=restricted(transfer,s.pot());
        }
    }
}

Json audit_plan(const Json& fixture,PublicTables& tables) {
    auto s=decode(fixture);
    require(fixture.value("native_reach",false) && !fixture.contains("ranges") &&
            s.street==3 && !s.terminal && !s.button && s.actor==1 && !s.bet[0] && !s.bet[1],
            "expected a native, unacted public river root");
    tables.prepare(s,2,true);
    Ranges ranges;
    for (auto& r:ranges) r.fill(1.);
    auto p=State::start(s.button);
    for (const auto& e:s.history) {
        require(p.street<3 && !condition(ranges[p.actor],p,tables.get(p),e.action),
                "unexpected off-menu or post-river prefix");
        advance(p,e.action,s.board);
    }
    for (auto& r:ranges) normalize(r,s.board);
    Audit audit(s,ranges);
    Json row={{"id",fixture.at("id")},{"public",encode(s)},{"pot_bb",s.pot()/100.},
              {"compatible_mass",audit.mass},{"compatible_hand_pairs",audit.compatible}};
    auto build=[&](bool wide) {
        audit.mapped=audit.queried=0;
        audit.decisions=0;
        auto tree=audit.build(s,2,nullptr,&tables.tables,wide);
        row[wide?"wide":"narrow"]={{"public_decisions",audit.decisions},
            {"mean_mapped_mass",audit.mapped/audit.queried},
            {"model",restricted(audit.score(tree,Policy::Model),s.pot())}};
        return tree;
    };
    const auto narrow=build(false),wide=build(true);
    {
        auto old=wide,trial=wide,next=wide;
        Comparison review{tables};
        review.apply(old,trial,next,s,2,true);
        row["jam_responses"]=std::move(review.nodes);
        auto score_both=[&](const char* label,const Tree& revised) {
            auto small=narrow;
            copy_jams(s,2,small,revised);
            row["narrow"][label]=restricted(audit.score(small,Policy::Model),s.pot());
            row["wide"][label]=restricted(audit.score(revised,Policy::Model),s.pot());
        };
        score_both("old",old);
        score_both("new",next);
    }
    evaluate_plan(audit,false,narrow,wide,row);
    evaluate_plan(audit,true,wide,wide,row);
    return row;
}

void plan_self_test() {
    self_test();
    auto s=decode({{"board","2c3d7s8hQd"},{"actions",{"c","x","x","x","x","x"}}});
    auto choices=menu(s,2,true);
    require(choices.size()==4 && choices[1].to==100 && choices[2].to==150 &&
            choices[3].to==9900,"unexpected 2BB wide menu");
    Ranges w{};
    w[0][combo(card("Ad"),card("As"))]=1;
    w[1][combo(card("Jd"),card("Jc"))]=.6;
    w[1][combo(card("Qh"),card("Qs"))]=.4;
    Audit audit(s,w);
    auto expanded=audit.build(s,2,nullptr,nullptr,true);
    // Use the wide plan as a known fallback for this synthetic check.
    const auto broad=solve_river_plan(s,w,budget,8,0,true);
    const auto small=solve_river_plan(s,w,budget,8,0,false);
    std::vector<int> prefix;
    install(expanded,s,2,audit,broad,true,true,prefix);
    plan_score(audit,expanded,broad,true,true);
    auto tree=audit.build(s,2,nullptr);
    auto base=plan_score(audit,tree,small,false,false);
    auto transfer=plan_score(audit,expanded,small,false,true);
    for (int p:{0,1}) near(base.fixed[p],transfer.fixed[p]);
}
} // namespace

int main(int argc,char** argv) try {
    plan_self_test();
    if (argc==2 && std::string(argv[1])=="--self-test") {
        std::cout<<Json{{"suite",plan_suite},{"self_test",true}}.dump()<<'\n';
        return 0;
    }
    std::string model,ranges;
    for (int i=1;i<argc;i+=2) {
        require(i+1<argc,"missing option argument");
        std::string key=argv[i];
        if (key=="--ranges" && ranges.empty()) ranges=argv[i+1];
        else if (key=="--model" && model.empty()) model=argv[i+1];
        else throw std::invalid_argument("unknown or duplicate option "+key);
    }
    require(!model.empty() && !ranges.empty(),"--model FILE --ranges FILE required");
    PublicTables tables(model);
    std::ifstream in(ranges);
    const auto fixtures=Json::parse(in);
    require(fixtures.is_array() && !fixtures.empty(),"expected nonempty fixture array");
    Json rows=Json::array(),summary=Json::object();
    std::set<std::string> ids;
    for (const auto& fixture:fixtures) {
        auto id=fixture.at("id").get<std::string>();
        require(!id.empty() && ids.insert(id).second,"empty or duplicate fixture ID");
        rows.push_back(audit_plan(fixture,tables));
        std::cerr<<"plan BR "<<rows.size()<<" "<<id<<'\n';
    }
    for (auto tree:{"narrow","wide"}) {
        int adopted=0;
        for (const auto& row:rows) adopted+=row.at(tree).at("solve").at("adopted").get<bool>();
        summary[tree]["adopted"]=adopted;
        for (auto label:{"model","old","new","plan","transfer"}) {
            if (!rows.front().at(tree).contains(label)) continue;
            double sum=0,worst=0;
            for (const auto& row:rows) {
                double value=row.at(tree).at(label).at("exploitability_pct");
                sum+=value;
                worst=std::max(worst,value);
            }
            summary[tree][label]={{"exploitability_pct",sum/rows.size()},{"worst_pct",worst}};
        }
    }
    Json report={{"suite",plan_suite},{"cases",std::move(rows)},{"summary",std::move(summary)},
                 {"self_test",true},{"scope","Equal public roots, BTN then BB, offline restricted trees only."},
                 {"fallback","Projected River v3 from first extra action, or entire root if plan not adopted."},
                 {"projection","Nearest raise-to chips, lower wins ties. Plans choose original sizes only."},
                 {"versions",{{"model","hu100-v1"},{"old","hu100-v1.2.0"},{"new","hu100-v1.3.1"}}},
                 {"inference_lanes",lanes},{"batch",batch},{"budget_ms",budget},{"iterations",iterations},
                 {"target_pct",target},{"elapsed_scope","One solver and export call, excluding model inference and audit."}};
    std::cout<<report.dump(2)<<'\n';
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
