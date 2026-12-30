// Isolated WPK9 decision process. The dealer stays in the original engine.
// This binary accepts only one player's information set and no arbitrary paths.
#include "wpk9_v2/policy.hpp"
#ifdef WPK2_RESOLVE
#include "wpk9_v2/resolve.hpp"
#endif
#include "hu/decision.hpp"
#include <cstdlib>
#include <iostream>
#include <set>

namespace {
using namespace wpk2;
using hu::Json;

void require(bool ok, const char* msg) {
    if(!ok)throw std::invalid_argument(msg);
}
int number(const Json& x) {
    require(x.is_number_integer()&&x>=0&&x<=std::numeric_limits<int>::max(),"invalid integer");
    return x.get<int>();
}
#ifdef WPK2_RESOLVE
using Engine=look::Bundle;
#else
using Engine=Model;
#endif
Json decide(const Engine& engine,const Json& q){
    const auto start=hu::now_ms();
#ifdef WPK2_RESOLVE
    auto tick=look::Clock::now();
    const auto& model=engine.value;
    look::History frames;
#else
    const auto& model=engine;
#endif
    require(q.at("op")=="decide"&&q.size()==16+q.count("request_id")+q.count("continuation"),
            "expected one decision");
    require(q.value("continuation","blueprint")=="blueprint","expected neural blueprint");
    require(number(q.at("sb"))==3&&number(q.at("bb"))==6&&q.at("allocation")=="proportional"&&
            q.at("rounding")=="floor","unsupported rule");
    const auto& mode=q.at("mode");
    const auto& profile=q.at("profile");
    require(profile=="wpk9-each-1sb"||profile=="wpk9-each-1bb","unsupported profile");
    require(mode=="flop_only"||mode=="every_hand"||mode=="fixed100","unsupported fee");
    const int ante=profile=="wpk9-each-1sb"?3:6;
    const int panel=(ante==6?3:0)+(mode=="flop_only"?0:mode=="every_hand"?1:2);
    const int seed=number(q.at("seed")),budget=number(q.at("budget_ms")),n=number(q.at("iterations"));
    require(budget>=1&&budget<=2400&&n>=1&&n<=1000000,"invalid time or iteration limit");
    Start init{{},{},number(q.at("button")),3,6,ante};
    init.dealt.set();
    const auto& chips=q.at("stack");
    require(chips.is_array()&&chips.size()==9,"expected nine stacks");
    for(int i=0;i<9;++i)init.stack[i]=number(chips[i]);
    Betting s(init);
    Path path;
    const auto& history=q.at("actions");
    require(history.is_array()&&history.size()<=2048,"invalid history");
#ifdef WPK2_RESOLVE
    frames.reserve(history.size());
#endif
    for(const auto& e:history){
        require(!s.done()&&e.is_array()&&e.size()==2&&number(e[0])==s.actor,"out of turn");
        Action move=hu::parse_action(e[1].get<std::string>());
#ifdef WPK2_RESOLVE
        frames.push_back({s,path,move});
#endif
        path.add(s,move); s.act(s.actor,move);
    }
    require(!s.done()&&number(q.at("seat"))==s.actor,"wrong actor");
    auto b=hu::parse_cards(q.at("board").get<std::string>());
    auto priv=hu::parse_cards(q.at("hole").get<std::string>());
    require(int(b.size())==(s.street?s.street+2:0)&&priv.size()==2,"invalid card count");
    std::bitset<52> seen;
    for(const Board* t:{&b,&priv})for(int c:*t){
        require(!seen[c],"duplicate card");
        seen.set(c);
    }
    const Hand h{priv[0],priv[1]};
    Advice v(model,s,path,h,b,panel);
    auto& m=v.menu;
#ifdef WPK2_RESOLVE
    const int ordinary=choose(v.prob,seed*0x1p-31);
    const look::Deadline timer{tick+std::chrono::milliseconds(budget)};
    auto opt=look::polish(engine,s,path,frames,h,b,panel,n,timer,v);
#endif
    const int picked=choose(v.prob,seed*0x1p-31);
    Json acts=Json::array(),probs=Json::array(),ev=Json::array(),adjusted=Json::array();
    for(int i=0;i<=fold;++i)if(m.ok[i]){
        acts.push_back(hu::token(m.move[i]));
        probs.push_back(v.prob[i]);
        ev.push_back(i==fold?0.f:v.raw[i]*m.scale);
        adjusted.push_back(v.scores[i]*m.scale);
    }
    Json out={{"actor",s.actor},{"call",m.call},{"pot",s.pot},{"actions",acts},{"prob",probs},
        {"action",hu::token(m.move[picked])},{"method","wpk2_net"},{"panel",panel},
        {"call_dominated",m.dominated},{"limited",false},{"iterations",0},
        {"guard",v.guard},{"ev_chips",ev},{"score_chips",adjusted},
        {"refinement",{{"source","wpk2"},{"network_count",model.nets.size()},
                       {"checksum",std::to_string(model.digest)}}},
        {"insurance","excluded"},{"elapsed_ms",hu::now_ms()-start}};
    if(s.can_raise())out["raise_to"]={s.min_to(),s.max_to()};
#ifdef WPK2_RESOLVE
    out["method"]=opt.accepted?"wpk2_resolve":"wpk2_net";
    out["experiment"]={{"searched",opt.attempted},{"adopted",opt.accepted},{"changed",ordinary!=picked},
        {"trigger",!opt.attempted?"skip":opt.enumerated?"terminal":s.street?"postflop":"preflop"}};
    out["limited"]=opt.limited;
    out["iterations"]=opt.samples;
    out["refinement"]["bundle"]=std::to_string(engine.digest);
    if(opt.attempted){
        Json sample=Json::array(),se=Json::array();
        for(int i=0;i<=fold;++i)if(m.ok[i]){
            sample.push_back(opt.mean[i]*m.scale);
            se.push_back(opt.error[i]*m.scale);
        }
        out["search"]={{"enumeration",opt.enumerated},{"trials",opt.trials},
            {"weight",opt.accepted?opt.fraction:0.f},{"mode_change",opt.changed},
            {"effective_combos",opt.effective},{"field_mass",opt.field},
            {"payoff_chips",sample},{"paired_se_chips",se}};
    }
#endif
    if(s.street)out["made_against_random"]={v.view.made.win,v.view.made.tie,v.view.made.lose};
    return out;
}
}
int main(int argc,char** argv)try{
    const char* file=argc==2?argv[1]:std::getenv("WPK9_PREFLOP_FILE");
    require(argc<=2&&file&&*file,"provide a versioned WPK2 weights file");
    Engine model(file);
    for(std::string line;std::getline(std::cin,line);){
        try {
            require(line.size()<=262144,"request too large");
            std::set<std::string> keys;
            auto q=Json::parse(line,[&](int depth,Json::parse_event_t e,Json& v){
                require(depth<=4,"nested input");
                if(e==Json::parse_event_t::key)
                    require(depth==1&&keys.insert(v.get<std::string>()).second,"duplicate or nested key");
                return true;
            });
            auto result=decide(model,q);
            if(q.contains("request_id"))result["request_id"]=number(q.at("request_id"));
            std::cout<<result.dump()<<std::endl;
        }catch(const Json::exception&){
            std::cout<<Json{{"error","invalid JSON field or type"}}.dump()<<std::endl;
        }catch(const std::exception& e){
            std::cout<<Json{{"error",e.what()}}.dump()<<std::endl;
        }
    }
}catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 1;}
