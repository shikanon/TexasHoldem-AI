// Small optional preflop add-on for the local simulator. No identity,
// external requests, outcomes or opponents' private cards are accepted.
#include "wpk9_table/network.hpp"
#include "hu/decision.hpp"
#include <cstdlib>
#include <iostream>
#include <set>

namespace {
using namespace wpk2;
using namespace wpk2::table;
using hu::Json;
void require(bool v){if(!v)throw std::invalid_argument("bad public context");}
int integer(const Json& x){
    require(x.is_number_integer()&&x>=0&&x<=2147483647);
    return x.get<int>();
}
Json run(const Json& q,const Model& model,const Ensemble& nets,Pricing cost){
    require(q.size()==7+q.count("request_id")&&q.at("op")=="table");
    Start start{{},Seats(511),integer(q.at("button")),3,6,3};
    require(q.at("stack").is_array()&&q.at("stack").size()==9);
    for(int j=0;j<9;++j)start.stack[j]=integer(q.at("stack")[j]);
    Betting s(start);
    Path p;
    require(q.at("actions").is_array()&&q.at("actions").size()<=100);
    for(const auto& entry:q.at("actions")){
        require(!s.done()&&!s.street&&entry.is_array()&&entry.size()==2&&integer(entry[0])==s.actor);
        const auto a=hu::parse_action(entry[1].get<std::string>());
        p.add(s,a);s.act(s.actor,a);
    }
    require(!s.done()&&!s.street&&integer(q.at("seat"))==s.actor);
    auto priv=hu::parse_cards(q.at("hole").get<std::string>());
    require(priv.size()==2&&priv[0]!=priv[1]);
    const auto& raw=q.at("counts");
    require(raw.is_array()&&raw.size()==9);
    Counters stats{};
    for(int i=0;i<9;++i){
        require(raw[i].is_array()&&raw[i].size()==24);
        for(int j=0;j<24;++j){
            require(raw[i][j].is_number());
            stats[i].xy[j]=raw[i][j].get<double>();
            if(i==s.actor)require(stats[i].xy[j]==0);
        }
        stats[i].features();
    }
    Hand h{priv[0],priv[1]};
    Advice a(model,s,p,h,{},0);
    bool active=eligible(s,p,a.menu);
    Json out={{"use",active},{"actor",s.actor},{"pot",s.pot},{"call",s.call()}};
    if(q.contains("request_id"))out["request_id"]=integer(q.at("request_id"));
    if(!active)return out;
    auto x=context(s,p,a.view,a.menu,stats,false);
    Estimate v(nets.eval(x));
    auto prob=v.mix(a.prob,a.menu.ok,cost);
    for(int k=0;k<=fold;++k)if(a.menu.ok[k]){
        out["actions"].push_back(hu::token(a.menu.move[k]));
        out["base"].push_back(a.prob[k]);
        out["prob"].push_back(prob[k]);
        out["gain"].push_back(v.gain[k]*a.menu.scale);
        out["loss"].push_back(v.down[k]*a.menu.scale);
        out["spread"].push_back(v.deviation[k]*a.menu.scale);
    }
    return out;
}
}

int main()try{
    auto get=[](const char* key){
        const char* path=std::getenv(key);
        require(path&&*path);
        return std::string(path);
    };
    look::Bundle model(get("WPK9_PREFLOP_FILE"));
    Ensemble nets(get("WPK9_TABLE_FILE"));
    auto price=Json::parse(get("WPK9_TABLE_PRICING"));
    require(price.is_array()&&price.size()==4);
    Pricing cost{price[0],price[1],price[2],price[3]};
    cost.check();
    for(std::string line;std::getline(std::cin,line);){
        try{
            require(line.size()<=262144);
            std::set<std::string> keys;
            auto q=Json::parse(line,[&](int depth,Json::parse_event_t e,Json& v){
                require(depth<=4);
                if(e==Json::parse_event_t::key)require(depth==1&&keys.insert(v.get<std::string>()).second);
                return true;
            });
            std::cout<<run(q,model.value,nets,cost).dump()<<std::endl;
        }catch(const std::exception&){std::cout<<"{\"error\":\"invalid public table decision\"}"<<std::endl;}
    }
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
