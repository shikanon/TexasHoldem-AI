// One independently enumerated restricted tree and one set of public model
// tables per root. The two defenses use identical ranges, deadlines and menus.
#define HU_MIX_AUDIT
#include "river_audit.cpp"
#include <atomic>
#include <future>

namespace {
constexpr int lanes=5, batch=16, budget=30000;
constexpr auto mix_suite="hu100-mix-audit-v2";

struct PublicTables {
    River net;
    std::map<std::string,PolicyTable> tables;
    std::map<std::string,size_t> age;
    size_t tick=0;
    struct Job { State state; PolicyTable* dest; };
    std::vector<Job> jobs;

    explicit PublicTables(const std::string& model):net(model,2) {}

    void schedule(const State& s) {
        const auto key=encode(s).dump();
        auto [it,inserted]=tables.try_emplace(key);
        age[key]=++tick;
        if (inserted) jobs.push_back({s,&it->second});
    }
    void visit(const State& s,int left,bool wide,bool expanded) {
        if (s.terminal) return;
        schedule(s);
        for (auto a:menu(s,left,wide,expanded)) {
            auto child=s;
            child.act(a);
            visit(child,left-(a.kind==Kind::Raise),wide,expanded);
        }
    }

    // The LRU survives across fixtures. Only evict between complete trees.
    void prepare(const State& root,int left,bool wide=false,bool expanded=false) {
        while (age.size()>64) {
            auto oldest=std::min_element(age.begin(),age.end(),
                [](const auto& a,const auto& b){return a.second<b.second;});
            tables.erase(oldest->first);
            age.erase(oldest);
        }
        State p=State::start(root.button);
        for (size_t i=0;i<root.history.size();++i) {
            schedule(p);
            // When the fixture itself faces a jam, the parent's check
            // continuation can lie outside the tree being audited.
            if (i+1==root.history.size() && !root.stack[1-root.actor] && !p.call()) {
                auto checked=p;
                checked.act({Kind::Check});
                if (!checked.terminal) schedule(checked);
            }
            advance(p,root.history[i].action,root.board);
        }
        require(p==root,"root replay mismatch");
        visit(root,left,wide,expanded);

        // No map mutation while workers are running. Only one writer per
        // table. All input buffers and outputs are local to predict_all.
        std::sort(jobs.begin(),jobs.end(),[](const Job& a,const Job& b) {
            return a.state.history.size()>b.state.history.size();
        });
        std::atomic<size_t> next{0};
        auto fill=[&] {
            for (;;) {
                auto i=next++;
                if (i>=jobs.size()) return;
                const auto& job=jobs[i];
                *job.dest=net.predict_all(job.state,batch);
                require(job.dest->size()==1326,"incomplete model table");
            }
        };
        std::vector<std::future<void>> workers;
        for (size_t k=1;k<std::min<size_t>(lanes,jobs.size());++k)
            workers.push_back(std::async(std::launch::async,fill));
        fill();
        for (auto& f:workers) f.get();
        jobs.clear();
    }
    const PolicyTable& get(const State& s) const {return tables.at(encode(s).dump());}
};

Json describe_result(const DefenseResult& r) {
    const bool adopted=r.status=="ok";
    Json row={{"status",r.status},{"adopted",adopted},{"mix",adopted?r.mix:0.},
              {"gap_pct_pre_jam",r.parent.error_pct},{"iterations",r.parent.iterations}};
    if (adopted || r.status=="risk_rejected") {
        row.update({{"bound_chips",r.bound_chips},{"raw_bound_chips",r.raw_bound_chips},
                    {"from_full_bound_chips",r.from_full_bound_chips},{"raw_br_chips",r.raw_br_chips},
                    {"fold_before",r.baseline.fold_prob},
                    {"forced_jam_attacker_bb_before",r.baseline.jam_chips/100},
                    {"guard_br_attacker_bb_before",r.baseline.br_chips/100}});
    }
    if (adopted) {
        require(r.mix>0 && r.mix<=1 && r.parent.error_pct>=0 && r.parent.error_pct<=.3,
                "invalid mix or parent certificate");
        require(r.candidate.br_chips<r.baseline.br_chips-1e-5 &&
                r.candidate.jam_chips<=r.baseline.jam_chips &&
                r.bound_chips<=r.raw_bound_chips+eps,"invalid local risk");
        row.update({{"fold_after",r.candidate.fold_prob},
                    {"forced_jam_attacker_bb_after",r.candidate.jam_chips/100},
                    {"guard_br_attacker_bb_after",r.candidate.br_chips/100},
                    {"worst_combo_br_increase_bb",r.worst_br_increase_chips/100}});
    }
    return row;
}

struct Comparison {
    const PublicTables& tables;
    Json nodes=Json::array();
    int adopted=0, mixed=0;

    void apply(Tree& old,Tree& trial,Tree& next,const State& s,int left,bool wide=false) {
        if (s.terminal) return;
        if (s.stack[1-s.actor]) {
            auto actions=menu(s,left,wide);
            for (size_t k=0;k<actions.size();++k) {
                auto child=s;
                child.act(actions[k]);
                apply(old.children.at(k),trial.children.at(k),next.children.at(k),child,left-(actions[k].kind==Kind::Raise),wide);
            }
            return;
        }
        require(s.call()>0 && old.policy.size()==2 && next.policy.size()==2 &&
                !s.history.empty() && s.history.back().street==3,"bad jam response");
        Json row={{"history",encode(s).at("actions")},{"defender",s.actor}};
        DefenseResult skipped;
        auto finish=[&](const DefenseResult& before,const DefenseResult& experiment,const DefenseResult& after) {
            row["trial"]=describe_result(experiment);
            row["old"]=describe_result(before);
            row["new"]=describe_result(after);
            nodes.push_back(std::move(row));
        };

        // The search worker sees native policies along this public history.
        // Never condition on a jam itself or a projected audit action mass.
        State p=State::start(s.button);
        Ranges ranges;
        for (auto& r:ranges) r.fill(1.);
        bool approximate=false;
        for (size_t i=0;i+1<s.history.size();++i) {
            auto a=s.history[i].action;
            if (!approximate) approximate=condition(ranges[p.actor],p,tables.get(p),a);
            advance(p,a,s.board);
        }
        if (!first_river_decision(p) || approximate || s.history.size()>32) {
            skipped.status=s.history.size()>32 ? "history_truncated" :
                           !first_river_decision(p) ? "prior_river_action" : "approximate_history";
            finish(skipped,skipped,skipped);
            return;
        }
        for (auto& r:ranges) normalize(r,s.board);
        auto checked=p;
        if (!p.call()) checked.act({Kind::Check});
        const PolicyTable empty;
        const auto& after_check=!p.call() && !checked.terminal ? tables.get(checked) : empty;
        const auto& baseline=tables.get(s);
        auto solve_one=[&](JamPolicy policy) {
            return solve_jam_defense(p,ranges,baseline,after_check,budget,iterations,.3,false,policy);
        };
        const auto before=solve_one(JamPolicy::Full);
        const auto experiment=solve_one(JamPolicy::MixAll);
        const auto after=solve_one(JamPolicy::OpenJam);
        const auto& expected=p.call() ? before : experiment;
        require(experiment.status==before.status && after.status==expected.status &&
                experiment.parent.iterations==before.parent.iterations,"inconsistent trial");
        near(after.mix,expected.mix);
        require(before.status!="timeout" && after.status!="timeout","incomplete offline defense");
        require(before.status==after.status && before.parent.iterations==after.parent.iterations,
                "admission or iteration drift");
        near(before.parent.error_pct,after.parent.error_pct);
        near(before.raw_bound_chips,after.raw_bound_chips);
        near(before.raw_br_chips,after.raw_br_chips);
        if (before.status=="ok") {
            ++adopted;
            if (after.mix<1) ++mixed;
            near(before.mix,1.);
            near(before.candidate.br_chips,after.raw_br_chips);
            near(before.baseline.br_chips,after.baseline.br_chips);
            near(before.baseline.jam_chips,after.baseline.jam_chips);
            require(after.candidate.br_chips<=before.candidate.br_chips+eps,"local BR increased");
            // At a jam only fold and call are legal, so projection is exact.
            // Check every compatible combo, regardless of its current reach.
            Audit forced(s,ranges);
            near(forced.mass,before.parent.compatible_mass);
            // The outer audit may use a sparse fixture. Rebuild this
            // two-edge node on the native reach support for the cross-check.
            const auto native=forced.build(s,1,nullptr,&tables.tables);
            near(forced.score(native,Policy::Model).fixed[p.actor],before.baseline.jam_chips);
            for (int i=0;i<1326;++i) if (!blocked(hand_of(i),s.board)) {
                auto install=[&](Tree& tree,const PolicyTable& proposal) {
                    const auto& d=proposal.at(i);
                    check_policy(s,d);
                    tree.policy[0][i]=prob(d,{Kind::Fold});
                    tree.policy[1][i]=prob(d,{Kind::Call});
                    near(tree.policy[0][i]+tree.policy[1][i],1.);
                };
                const double original=prob(baseline.at(i),{Kind::Fold});
                install(old,before.table);
                install(trial,experiment.table);
                install(next,after.table);
                near(next.policy[0][i],p.call()?old.policy[0][i]:trial.policy[0][i]);
                near(next.policy[0][i],std::lerp(original,old.policy[0][i],after.mix));
            }
            near(forced.score(old,Policy::Model).fixed[p.actor],before.candidate.jam_chips);
            near(forced.score(trial,Policy::Model).fixed[p.actor],experiment.candidate.jam_chips);
            near(forced.score(next,Policy::Model).fixed[p.actor],after.candidate.jam_chips);
        }
        finish(before,experiment,after);
    }
};

Json restricted(const Outcome& o,int pot) {
    return {{"br_bb",bb(o.br)},{"self_play_bb",bb(o.fixed)},
            {"exploitability_pct",exploitability(o.br,pot)}};
}

#ifndef HU_PLAN_AUDIT
Json compare_root(const Json& fixture,PublicTables& tables) {
    const auto s=decode(fixture);
    require(s.street==3 && !s.terminal && s.button==0,"expected live river");
    const int left=s.call()?1:2;
    tables.prepare(s,left);
    Ranges ranges;
    if (fixture.value("native_reach",false)) {
        require(!fixture.contains("ranges") && !s.bet[0] && !s.bet[1] && s.actor==1,
                "native reach requires a fresh river start");
        for (auto& r:ranges) r.fill(1.);
        auto p=State::start(s.button);
        for (const auto& e:s.history) {
            require(p.street<3 && !condition(ranges[p.actor],p,tables.get(p),e.action),
                    "unexpected off-menu or post-river prefix");
            advance(p,e.action,s.board);
        }
        for (auto& r:ranges) normalize(r,s.board);
    } else {
        const auto& q=fixture.at("ranges");
        require(q.is_array() && q.size()==2 && q[0].is_array() && q[1].is_array() &&
                q[0].size()==1326 && q[1].size()==1326,"bad range shape");
        ranges=q.get<Ranges>();
    }
    Audit audit(s,ranges);
    auto old=audit.build(s,left,nullptr,&tables.tables);
    auto next=old;
    auto trial=old;
    const auto base=audit.score(old,Policy::Model);
    Comparison review{tables};
    review.apply(old,trial,next,s,left);
    const auto prev=review.adopted ? audit.score(old,Policy::Model) : base;
    const auto experiment=review.adopted ? audit.score(trial,Policy::Model) : base;
    const auto revised=review.mixed ? audit.score(next,Policy::Model) : prev;
    return {{"id",fixture.at("id")},{"public",encode(s)},{"pot_bb",s.pot()/100.},
            {"public_decisions",audit.decisions},{"compatible_mass",audit.mass},
            {"compatible_hand_pairs",audit.compatible},{"mean_mapped_mass",audit.mapped/audit.queried},
            {"trial",restricted(experiment,s.pot())},{"model",restricted(base,s.pot())},{"old",restricted(prev,s.pot())},
            {"new",restricted(revised,s.pot())},{"adopted",review.adopted},{"mixed",review.mixed},
            {"jam_responses",std::move(review.nodes)}};
}
#endif
} // namespace

#ifndef HU_PLAN_AUDIT
int main(int argc,char** argv) try {
    std::string model;
    std::vector<std::string> inputs;
    self_test();
    if (argc==2 && std::string(argv[1])=="--self-test") {
        std::cout<<Json{{"suite",mix_suite},{"self_test",true}}.dump()<<'\n';
        return 0;
    }
    for (int i=1;i<argc;i+=2) {
        require(i+1<argc,"missing option argument");
        std::string key=argv[i];
        if (key=="--ranges") inputs.emplace_back(argv[i+1]);
        else if (key=="--model" && model.empty()) model=argv[i+1];
        else throw std::invalid_argument("unknown or duplicate option "+key);
    }
    require(!model.empty() && !inputs.empty(),"--model FILE --ranges FILE [--ranges FILE ...] required");
    PublicTables tables(model);
    Json rows=Json::array(), summary=Json::object();
    std::set<std::string> ids;
    for (const auto& path:inputs) {
        std::ifstream in(path);
        const auto cases=Json::parse(in);
        require(cases.is_array() && !cases.empty(),"expected nonempty fixture array");
        for (const auto& fixture:cases) {
            auto id=fixture.at("id").get<std::string>();
            require(!id.empty() && ids.insert(id).second,"empty or duplicate fixture ID");
            rows.push_back(compare_root(fixture,tables));
            std::cerr<<"restricted BR "<<rows.size()<<" "<<id<<'\n';
        }
    }
    for (auto label:{"model","old","trial","new"}) {
        double sum=0,worst=0;
        for (const auto& row:rows) {
            const double value=row.at(label).at("exploitability_pct");
            sum+=value;
            worst=std::max(worst,value);
        }
        summary[label]={{"exploitability_pct",sum/rows.size()},{"worst_pct",worst}};
    }
    Json report={{"suite",mix_suite},{"cases",std::move(rows)},{"summary",std::move(summary)},
                 {"self_test",true},{"scope","Equal public roots, BTN then BB. Completed offline defenses in a restricted tree only."},
                 {"projection","nearest raise-to chips, lower wins ties, checks calls folds unchanged"},
                 {"versions",{{"model","hu100-v1"},{"old","hu100-v1.2.0"},{"trial","hu100-v1.3.0"},{"new","hu100-v1.3.1"}}},
                 {"inference_lanes",lanes},{"batch",batch},{"budget_ms",budget},{"iterations",iterations}};
    std::cout<<report.dump(2)<<'\n';
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
#endif
