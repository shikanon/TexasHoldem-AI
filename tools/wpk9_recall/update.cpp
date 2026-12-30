// Drop-in observer for the separate paired trial. The gate can only
// change the weighting of completed public observations. The original
// trust scores, change detection, restart counts and cold period are shared.
#include "wpk9_recall/retention.hpp"
#include <nlohmann/json.hpp>
#include <iostream>
#include <memory>
#include <set>

namespace {
using namespace wpk2::recall;
using Json=nlohmann::ordered_json;
struct PublicHistory {
    std::array<Memory,9> history{};
    std::array<Counter,9> fixed{};
    int n=0,seat=-1,alarms=0;
    Json consume(const Gate& gate,bool middleOnly,const Json& req){
        require(req.is_object()&&req.size()==5&&req.at("op")=="update");
        for(const char* key:{"seat","first","request_id"})
            require(req.at(key).is_number_integer()&&req.at(key)>=0&&req.at(key)<=2147483647);
        const int owner=req.at("seat"),first=req.at("first");
        const auto& entries=req.at("events");
        require(owner<9&&entries.is_array()&&!entries.empty()&&entries.size()<=24);
        if(!first){
            for(auto& s:history)s=Memory{};
            fixed.fill(Counter{});
            seat=owner;
            n=alarms=0;
        }
        require(seat==owner&&first==n&&n+entries.size()<=100000);
        for(const auto& row:entries){
            require(row.is_array()&&row.size()==9);
            for(int j=0;j<9;++j){
                if(j==seat){require(row[j].is_null());continue;}
                require(row[j].is_array()&&row[j].size()==24);
                Counter event;
                event.xy=row[j].get<decltype(event.xy)>();
                alarms+=history[j].commit(event);
                if(middleOnly)fixed[j].commit(event);
            }
            ++n;
        }
        Json counts=Json::array(),trust=Json::array(),details=Json::array();
        for(int i=0;i<9;++i){
            auto& m=history[i];
            auto w=middleOnly?Weights{{{0,1,0},{0,1,0}}}:gate(features(m));
            if(middleOnly){
                auto row=fixed[i].xy;
                const double k=std::min(1.,41./std::max(1.,row[0]));
                for(auto& x:row)x*=k;
                counts.push_back(row);
            }else counts.push_back(blend(m,w).xy);
            trust.push_back(m.trust());
            details.push_back({{"weights",w[0]},{"postWeights",w[1]},{"age",m.age()},
                {"resets",m.restarts},{"opportunities",m.traces[0].total.xy[0]},
                {"gain",m.gain},{"change",m.change}});
        }
        return {{"request_id",req.at("request_id")},{"seat",seat},{"completed",n},
            {"alarms",alarms},{"counts",counts},{"strength",trust},{"details",details}};
    }
};
}
int main()try{
    const char* path=std::getenv("WPK9_CLOCKS_FILE");
    require(path&&*path);
    Gate gate(path);
    const char* control=std::getenv("WPK9_MIDDLE_ONLY");
    require(!control||std::string(control)=="1");
    auto table=std::make_unique<PublicHistory>();
    for(std::string line;std::getline(std::cin,line);){
        try{
            require(line.size()<=262144);
            std::set<std::string> keys;
            auto q=Json::parse(line,[&](int depth,Json::parse_event_t event,Json& value){
                require(depth<=5);
                if(event==Json::parse_event_t::key)require(depth==1&&keys.insert(value.get<std::string>()).second);
                return true;
            });
            auto response=table->consume(gate,control!=nullptr,q);
            std::cout<<response.dump()<<std::endl;
        }catch(const std::exception&){
            table=std::make_unique<PublicHistory>();
            std::cout<<R"({"error":"invalid public counts"})"<<std::endl;
        }
    }
}catch(const std::exception&){std::cerr<<"invalid mixture data\n";return 1;}
