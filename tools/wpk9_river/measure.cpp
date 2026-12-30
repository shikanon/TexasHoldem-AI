// Offline only. Recompute the baseline's first move for every hand, then
// give it the best possible continuation on the same bounded river tree.
#include "wpk9_river/solver.hpp"
#include "hu/decision.hpp"
#include <iostream>
#include <string>
using namespace wpk2::river;
using namespace wpk2;
using hu::Json;

static Json result(const Readout& r){
    return {{"lower",r.lower},{"upper",r.upper},{"fit",r.fit},{"defense",r.defense},
            {"expected",r.expected},{"cycles",r.turns}};
}
int main(int argc,char** argv)try{
    ensure(argc==2);
    Bundle model(argv[1]);
    Json q;std::cin>>q;
    ensure(q.size()==5&&q.contains("button")&&q.contains("stack")&&q.contains("actions")
            &&q.contains("seat")&&q.contains("board"));
    Start initial{q.at("stack").get<Chips>(),Seats(511),q.at("button").get<int>(),3,6,3};
    Betting s(initial);
    Path path;History history;
    for(auto& step:q.at("actions")){
        ensure(step.size()==2&&s.actor==step[0]);
        auto a=hu::parse_action(step[1].get<std::string>());
        history.push_back({s,path,a});
        path.add(s,a);s.act(s.actor,a);
    }
    ensure(s.live.count()==2&&s.street==3&&s.can_raise()&&s.actor==q.at("seat"));
    Board b=hu::parse_cards(q.at("board").get<std::string>());
    Deadline d{Clock::now()+std::chrono::seconds(180)};
    Public pub(s,model,b,0,history,d);
    Solver free(pub,model,s,path,0,.5,d);
    free.solve(64);
    auto open=free.report(*free.tree,0,64);
    Solver fixed(pub,model,s,path,0,.5,d);
    fixed.fixed_root=true;
    auto& edges=fixed.tree->edges;
    Row den=pub.pay(pub.reach[1],{1,1,1});
    double tv=0,changed=0;
    int searched=0;
    for(int i=0;i<size;++i){
        const auto h=pub.hand[i];
        Advice a(model.value,s,path,h,b,0);
        // Exactly the frozen search. This pass is expensive and never runs
        // in the action path. Every query gets its own 2.4 s deadline.
        auto info=polish(model,s,path,history,h,b,0,5408,
                         {Clock::now()+std::chrono::milliseconds(2400)},a);
        ensure(!info.limited);
        searched+=info.accepted;
        double total=0;
        for(auto& e:edges)total+=a.prob[e.key];
        ensure(std::abs(total-1)<2e-6);
        const double pr=den[i]*pub.reach[0][i]/pub.pairs;
        int leading=0,next=0;
        for(size_t k=0;k<edges.size();++k){
            auto& e=edges[k];auto& other=free.tree->edges[k];
            ensure(e.key==other.key);
            e.policy[i]=a.prob[e.key]/total;
            if(e.policy[i]>edges[leading].policy[i])leading=k;
            if(other.policy[i]>free.tree->edges[next].policy[i])next=k;
            tv+=.5*pr*std::abs(e.policy[i]-other.policy[i]);
        }
        if(leading!=next)changed+=pr;
    }
    auto expected=std::vector<Row>();
    for(const auto& e:edges)expected.push_back(e.policy);
    fixed.solve(192);
    auto locked=fixed.report(*fixed.tree,0,192);
    for(size_t k=0;k<edges.size();++k)
        for(int i=0;i<size;++i)ensure(std::abs(edges[k].policy[i]-expected[k][i])<1e-10);
    ensure(locked.lower<=open.upper+1e-6);
    // The interval is a game-theoretic bracket conditional on the two
    // ranges and the action tree, not a frequentist interval for profit.
    Json out={{"hands",size},{"searched",searched},{"pot",s.pot},{"nodes",open.nodes},
              {"tv",tv},{"mode_change",changed},{"locked",result(locked)},{"solver",result(open)}};
    std::cout<<out.dump()<<'\n';
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
