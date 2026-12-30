#pragma once
// Strict room-0 projection for the optional secondary engines. The callback
// is given the legal public path, the hero holding and the visible board.
#include "wpk9_field/search.hpp"
#include "hu/decision.hpp"
#include <iostream>
#include <set>
namespace wpk2::field {
using hu::Json;
inline void require(bool x){if(!x)throw std::runtime_error("invalid field state");}
inline int integer(const Json& x){
    require(x.is_number_integer()&&x>=0&&x<=2147483647);
    return x.get<int>();
}
template<class Callback> Json public_view(const Json& q,Callback&& fn){
    const auto started=look::Clock::now();
    require(q.is_object()&&q.at("profile")=="wpk9-each-1sb"&&
        q.at("mode")=="flop_only"&&q.at("allocation")=="proportional"&&q.at("rounding")=="floor"&&
        integer(q.at("sb"))==3&&integer(q.at("bb"))==6);
    const int it=integer(q.at("iterations")),ms=integer(q.at("budget_ms"));
    const int seed=integer(q.at("seed"));
    require(it&&it<=1000000&&ms&&ms<=2400);
    Start initial{{},Seats(511),integer(q.at("button")),3,6,3};
    const auto& stacks=q.at("stack");
    require(stacks.is_array()&&stacks.size()==9);
    for(int a=0;a<9;++a)initial.stack[a]=integer(stacks[a]);
    Betting s(initial);
    Path p;
    look::History frames;
    const auto& actions=q.at("actions");
    require(actions.is_array()&&actions.size()<=2048);
    for(const auto& step:actions){
        require(!s.done()&&step.is_array()&&step.size()==2&&integer(step[0])==s.actor);
        auto a=hu::parse_action(step[1].get<std::string>());
        frames.push_back({s,p,a});
        p.add(s,a);
        s.act(s.actor,a);
    }
    require(!s.done()&&s.actor==integer(q.at("seat")));
    auto hole=hu::parse_cards(q.at("hole").get<std::string>());
    auto board=hu::parse_cards(q.at("board").get<std::string>());
    require(hole.size()==2&&int(board.size())==(s.street?s.street+2:0));
    std::bitset<52> used;
    for(auto* hand:{&hole,&board})for(int c:*hand){require(!used[c]);used.set(c);}
    Hand h{hole[0],hole[1]};
    return fn(s,p,frames,h,board,it,seed,ms,started);
}
template<class Callback> int serve(Callback&& decide){
    for(std::string s;std::getline(std::cin,s);){
        try{
            require(s.size()<262144);
            std::set<std::string> fields;
            auto q=Json::parse(s,[&](int depth,Json::parse_event_t event,Json& val){
                require(depth<=4);
                if(event==Json::parse_event_t::key)
                    require(depth==1&&fields.insert(val.get<std::string>()).second);
                return true;
            });
            std::cout<<decide(q).dump()<<std::endl;
        }catch(const std::exception&){std::cout<<R"({"error":"invalid field decision"})"<<std::endl;}
    }
    return 0;
}
} // namespace wpk2::field
