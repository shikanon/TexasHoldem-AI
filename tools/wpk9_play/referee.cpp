// Practice table. At open decisions the rules process sees no cards.
// Only after every wager is closed do we send it any showdown cards.
#include "hu/decision.hpp"
#include "wpk9_v2/state.hpp"
#include <iostream>
#include <set>

namespace {
using hu::Json;
using namespace multi;
void require(bool ok){if(!ok)throw std::invalid_argument("incorrect practice hand");}
int num(const Json& v){
    require(v.is_number_integer()&&v>=0&&v<=2147483647);
    return v.get<int>();
}
Json indices(Seats s){
    Json a=Json::array();
    for(int i=0;i<9;++i)if(s[i])a.push_back(i);
    return a;
}
Json answer(const Json& q){
    const bool award=q.at("op")=="award";
    require(q.is_object()&&q.size()==(award?8:6)&&(award||q.at("op")=="turn"));
    int room=num(q.at("room")),button=num(q.at("button"));
    const auto& balance=q.at("stack");
    require(room<6&&button<9&&balance.is_array()&&balance.size()==9);
    Start init{{},Seats(511),button,3,6,room>=3?6:3};
    for(int i=0;i<9;++i)init.stack[i]=num(balance[i]);
    Betting s(init);
    auto& actions=q.at("actions");
    require(actions.is_array()&&actions.size()<=2048);
    for(const auto& step:actions){
        require(!s.done()&&step.is_array()&&step.size()==2&&num(step[0])==s.actor);
        const auto token=step[1].get<std::string>();
        const auto a=hu::parse_action(token);
        require(hu::token(a)==token);
        s.act(s.actor,a);
    }
    Json out={{"request_id",num(q.at("request_id"))},{"actor",s.actor},{"street",s.street},
        {"live",indices(s.live)},{"stack",s.stack},{"bets",s.bet},{"paid",s.paid},{"pot",s.pot},
        {"returned",s.returned},{"done",s.done()}};
    if(!s.done()){
        require(!award);
        out["legal"]={{"pot",s.pot},{"call",s.call()},{"raise",s.can_raise()},
            {"min",s.min_to()},{"max",s.max_to()}};
    }else if(award){
        Chips ranks{};
        const auto& hands=q.at("show");
        auto board=hu::parse_cards(q.at("board").get<std::string>());
        const bool compare=s.live.count()>1;
        require(hands.is_array()&&hands.size()==9&&board.size()==(compare?5:0));
        std::bitset<52> seen;
        auto add=[&](int k){require(!seen[k]);seen.set(k);};
        for(int k:board)add(k);
        Json ids=Json::array();
        for(int i=0;i<9;++i){
            if(!compare||!s.live[i]){
                require(hands[i].is_null());
                ids.push_back(nullptr);
            }else{
                auto h=hu::parse_cards(hands[i].get<std::string>());
                require(h.size()==2);
                add(h[0]);add(h[1]);
                ranks[i]=hu::rank7({h[0],h[1]},board);
                ids.push_back(ranks[i]>>20);
            }
        }
        auto r=settle(s,button,6,wpk2::rules(room),ranks);
        Json pots=Json::array();
        for(const auto& p:r.pots)pots.push_back({{"gross",p.gross},{"fee",p.fee},
            {"winners",indices(p.winners)},{"eligible",indices(p.eligible)},{"awards",p.awards}});
        out["result"]={{"pots",pots},{"classes",ids},{"fee",r.fee},{"net",r.net},
                       {"won",r.won},{"next",r.next_stack}};
    }
    return out;
}
}
int main(){
    for(std::string s;std::getline(std::cin,s);){
        try{
            require(s.size()<262144);
            std::set<std::string> keys;
            auto q=Json::parse(s,[&](int depth,Json::parse_event_t ev,Json& value){
                require(depth<=4);
                if(ev==Json::parse_event_t::key)require(depth==1&&keys.insert(value.get<std::string>()).second);
                return true;
            });
            std::cout<<answer(q).dump()<<std::endl;
        }catch(const std::exception&){std::cout<<R"({"error":"bad practice hand"})"<<std::endl;}
    }
}
