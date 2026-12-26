// Extract open-jam LP inputs without using fixture weights to plan actions.
#define HU_MIX_AUDIT
#include "river_audit.cpp"
#include "hu/river_strategy.hpp"

namespace {
void install_locked_plan(const RiverPlan& plan,const State& s,Tree& n,int left,
                         std::vector<int>& prefix) {
    if (s.terminal) return;
    const auto actions=menu(s,left,true);
    const auto& policy=plan.tables.at(prefix);
    n.policy.resize(actions.size());
    for (int i=0;i<1326;++i) {
        if (blocked(hand_of(i),s.board)) continue;
        check_policy(s,policy.at(i));
        require(policy[i].size()==actions.size(),"wrong number of actions");
        for (size_t k=0;k<actions.size();++k) {
            require(policy[i][k].action==actions[k],"menu mismatch");
            n.policy[k][i]=policy[i][k].prob;
        }
    }
    for (size_t k=0;k<actions.size();++k) {
        auto child=s;
        child.act(actions[k]);
        prefix.push_back(actions[k].to);
        install_locked_plan(plan,child,n.children.at(k),left-(actions[k].kind==Kind::Raise),prefix);
        prefix.pop_back();
    }
}
}

int main(int argc,char** argv) try {
    require(argc==4,"expected MODEL FIXTURES ID");
    const auto fixtures=Json::parse(std::ifstream(argv[2]));
    const auto match=std::find_if(fixtures.begin(),fixtures.end(),[&](const auto& f){
        return f.at("id")==argv[3];
    });
    require(match!=fixtures.end(),"unknown fixture");
    const auto& fixture=*match;
    const auto s=decode(fixture);
    auto root=State::start(s.button);
    Ranges ranges;
    for (auto& r:ranges) r.fill(1.);
    River model(argv[1],2);
    for (const auto& e:s.history) {
        if (e.street==3) break;
        auto policy=model.predict_all(root,16);
        require(!condition(ranges[root.actor],root,policy,e.action),"approximate history");
        advance(root,e.action,s.board);
    }
    for (auto& r:ranges) normalize(r,s.board);
    auto check=root;
    const Action jam{Kind::Raise,root.max_to()};
    check.act(jam);
    require(root.street==3 && check==s,"fixture is not facing an opening river all-in");

    const auto plan=solve_river_plan(root,ranges,30000,1600,.3,true);
    require(plan.root.status=="ok","incomplete solve");
    const auto net=model.predict_all(root,16);
    const auto& answer=plan.tables.at({jam.to});
    PlanSession session;
    const auto live=session.choose(root,ranges,s,30000);
    require(live!=nullptr,"no live plan");
    const int a=root.actor, d=1-a;
    Audit audit(root,ranges);
    auto tree=audit.build(root,2,nullptr,nullptr,true);
    std::vector<int> prefix;
    install_locked_plan(plan,root,tree,2,prefix);
    const auto caps=audit.walk(tree,a,audit.weights[d],Policy::Model).br;
    Range native{},call{},rank{};
    double max_cfv_error=0;
    for (int i=0;i<1326;++i) if (!blocked(hand_of(i),s.board)) {
        native[i]=prob(net[i],jam);
        call[i]=prob(answer[i],{Kind::Call});
        rank[i]=rank7(hand_of(i),s.board);
        max_cfv_error=std::max(max_cfv_error,std::abs(caps[i]-plan.root.br_cfv[a][i]));
        near(prob(live->at(i),{Kind::Call}),call[i]);
    }
    require(max_cfv_error<1e-6,"independent BR mismatch");
    std::cout<<Json{{"id",fixture.at("id")},{"root",encode(root)},{"attacker",a},
        {"initial",root.initial},{"pot",root.pot()},{"jam_pot",s.pot()},
        {"ranges",ranges},{"fixed",fixture.at("ranges")},{"cap",plan.root.br_cfv[a]},
        {"call",call},{"native",native},{"rank",rank},{"err",plan.root.error_pct},
        {"mass",plan.root.compatible_mass},{"iterations",plan.root.iterations},
        {"max_cfv_error_chips",max_cfv_error}}.dump()<<'\n';
    return 0;
} catch (const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
