// Validate a completed synthetic hand and emit its public betting events.
// Deliberately accepts no private cards, board, winner, profit or seat IDs
// other than the numeric action order in this single table.
#include "hu/decision.hpp"
#include "multi/betting.hpp"
#include <algorithm>
#include <iostream>
#include <set>
namespace {
using hu::Json;
using multi::Betting;
void require(bool ok){if(!ok)throw std::invalid_argument("invalid completed hand");}
int number(const Json& v){
    require(v.is_number_integer()&&v>=0&&v<=2147483647);
    return v.get<int>();
}
Json complete(const Json& input){
    require(input.size()==5&&input.at("op")=="complete");
    auto& stacks=input.at("stack");
    int btn=number(input.at("button"));
    require(stacks.is_array()&&stacks.size()==9&&btn<9);
    multi::Start initial{{},multi::Seats(511),btn,3,6,3};
    for(int i=0;i<9;++i)initial.stack[i]=number(stacks[i]);
    Betting s(initial);
    Json actions=Json::array(),live=Json::array();
    const auto& line=input.at("actions");
    require(line.is_array()&&line.size()<=2048);
    for(const auto& step:line){
        require(!s.done()&&step.is_array()&&step.size()==2&&number(step[0])==s.actor);
        auto a=hu::parse_action(step[1].get<std::string>());
        const int seat=s.actor;
        actions.push_back({{"seat",seat},{"action",hu::token(a)},{"street",s.street},
           {"bet",s.bet[seat]},{"pot",s.pot},{"call",s.call()},
           {"to_call",*std::max_element(s.bet.begin(),s.bet.end())},{"can_raise",s.can_raise()}});
        s.act(seat,a);
    }
    require(s.done());
    for(int i=0;i<9;++i)if(s.live[i])live.push_back(i);
    return {{"request_id",number(input.at("request_id"))},{"button",btn},{"bb",6},
            {"actions",actions},{"live",live},{"saw_flop",s.street>0||s.live.count()>1}};
}
}
int main(){
    for(std::string line;std::getline(std::cin,line);){
        try{
            require(line.size()<=262144);
            std::set<std::string> keys;
            auto input=Json::parse(line,[&](int depth,Json::parse_event_t e,Json& v){
                require(depth<=4);
                if(e==Json::parse_event_t::key)require(depth==1&&keys.insert(v.get<std::string>()).second);
                return true;
            });
            std::cout<<complete(input).dump()<<std::endl;
        }catch(const std::exception&){std::cout<<"{\"error\":\"invalid completed hand\"}"<<std::endl;}
    }
}
