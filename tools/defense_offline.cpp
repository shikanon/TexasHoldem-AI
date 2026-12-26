// Offline post-match analysis only. No access to the deck, opponent or payoffs.
// Reconstruct public reach, solve the parent, then read the acting hand's row.
#include "hu/decision.hpp"
#include "hu/range.hpp"
#include "hu/river.hpp"
#include "hu/solver.hpp"
#include <iostream>

using namespace hu;
namespace {
Json resolve(River& net,const State& s, Hand hero) {
    if(s.initial!=10000 || s.street!=3 || s.terminal || s.call()<=0 ||
       s.stack[1-s.actor] || s.history.empty() || s.history.back().street!=3 ||
       s.history.back().action.kind!=Kind::Raise || hero[0]==hero[1] || blocked(hero,s.board))
        throw std::invalid_argument("not a HU100 river jam");
    const auto old=prob(net.predict(s,hero),{Kind::Call});
    Json result={{"before",old},{"after",old}};
    State p=State::start(s.button);
    std::vector<State> prefix;
    for(size_t i=0;i+1<s.history.size();++i) {
        prefix.push_back(p);
        advance(p,s.history[i].action,s.board);
    }
    if(!first_river_decision(p)) {
        result["status"]="prior_river_action";
        return result;
    }
    for(size_t i=0;i<prefix.size();++i) {
        auto a=s.history[i].action;
        if(a.kind!=Kind::Raise) continue;
        const auto& q=prefix[i];
        int id=0;
        while(blocked(hand_of(id),q.board)) ++id;
        bool off=false;
        likelihood(net.predict(q,hand_of(id)),a,off);
        if(off) {
            result["status"]="approximate_history";
            return result;
        }
    }
    Ranges ranges;
    for(auto& r:ranges) r.fill(1.);
    for(size_t i=0;i<prefix.size();++i) {
        const auto& q=prefix[i];
        if(condition(ranges[q.actor],q,net.predict_all(q),s.history[i].action)) {
            result["status"]="approximate_history";
            return result;
        }
    }
    for(auto& r:ranges) normalize(r,s.board);
    PolicyTable after_check;
    if(!p.call()) {
        State checked=p;
        checked.act({Kind::Check});
        if(!checked.terminal) after_check=net.predict_all(checked);
    }
    // defense_offline.py reconstructs the pre-mixture 1.1.0 holdout only.
    auto r=solve_jam_defense(p,ranges,net.predict_all(s),after_check,30000,1600,.3,false,JamPolicy::Full);
    result["status"]=r.status;
    if(r.status=="timeout") throw std::runtime_error("incomplete offline analysis");
    if(r.status=="ok") {
        if(!(r.parent.error_pct>=0 && r.parent.error_pct<=.3 &&
             r.candidate.br_chips<r.baseline.br_chips-1e-5 &&
             r.candidate.jam_chips<=r.baseline.jam_chips))
            throw std::runtime_error("risk gate mismatch");
        const auto& policy=r.table.at(combo(hero));
        check_policy(s,policy);
        result["after"]=prob(policy,{Kind::Call});
        result["range_fold"]=r.candidate.fold_prob;
    }
    return result;
}
}
int main(int argc,char** argv) try {
    if(argc!=2) throw std::invalid_argument("provide the frozen ONNX file");
    River net(argv[1],2);
    std::string line;
    while(std::getline(std::cin,line)) {
        auto q=Json::parse(line);
        if(q.size()!=4) throw std::invalid_argument("unexpected private data");
        auto cards=parse_cards(q.at("hand").get<std::string>());
        if(cards.size()!=2) throw std::invalid_argument("expected two hole cards");
        std::cout<<resolve(net,decode(q),Hand{cards[0],cards[1]}).dump()<<std::endl;
    }
} catch(const std::exception& e) { std::cerr<<e.what()<<'\n';return 1; }
