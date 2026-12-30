// Processes only closed-hand opportunity/hit counts. An empty first
// index starts a new table. No hole cards, board or result fields.
#include "wpk9_fusion/memory.hpp"
#include <nlohmann/json.hpp>
#include <iostream>
#include <set>

namespace {
using namespace wpk2::drift;
using Json=nlohmann::ordered_json;
struct Session {
    int completed=0,owner=-1,alarms=0;
    std::array<wpk2::fusion::Memory,9> memory{};
    Json apply(const Json& req){
        require(req.size()==5&&req.at("op")=="update");
        for(const char* key:{"seat","first","request_id"})
            require(req.at(key).is_number_integer()&&req.at(key)>=0&&req.at(key)<=2147483647);
        const int seat=req.at("seat"),first=req.at("first");
        const auto& rows=req.at("events");
        require(seat<9&&rows.is_array()&&!rows.empty()&&rows.size()<=24);
        if(first==0){
            for(auto& filter:memory)filter=wpk2::fusion::Memory{};
            completed=alarms=0;
            owner=seat;
        }
        require(completed==first&&owner==seat&&completed<100000);
        for(const auto& line:rows){
            require(line.is_array()&&line.size()==9);
            for(int k=0;k<9;++k){
                if(k==owner){require(line[k].is_null());continue;}
                require(line[k].is_array()&&line[k].size()==24);
                Counter e;
                e.xy=line[k].get<decltype(e.xy)>();
                alarms+=memory[k].commit(e);
            }
            ++completed;
        }
        Json counts=Json::array();
        Json strength=Json::array(),details=Json::array();
        for(int k=0;k<9;++k){
            const auto& e=memory[k];
            counts.push_back(e.profile().xy);
            strength.push_back(e.trust());
            details.push_back({{"age",e.age()},{"resets",e.restarts},{"weights",e.weights()},
              {"gain",e.gain},{"change",e.change},{"opportunities",e.traces[0].total.xy[0]}});
        }
        return {{"request_id",req.at("request_id")},{"seat",owner},{"completed",completed},
                {"alarms",alarms},{"counts",counts},{"strength",strength},{"details",details}};
    }
};
}
int main(){
    auto table=std::make_unique<Session>();
    for(std::string s;std::getline(std::cin,s);){
        try{
            require(s.size()<=262144);
            std::set<std::string> keys;
            auto q=Json::parse(s,[&](int depth,Json::parse_event_t event,Json& val){
                require(depth<=5);
                if(event==Json::parse_event_t::key)
                    require(depth==1&&keys.insert(val.get<std::string>()).second);
                return true;
            });
            std::cout<<table->apply(q).dump()<<std::endl;
        }catch(...){
            table=std::make_unique<Session>();
            std::cout<<R"({"error":"invalid public counts"})"<<std::endl;
        }
    }
}
