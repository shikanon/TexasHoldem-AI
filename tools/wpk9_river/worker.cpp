// Experimental standalone decision process. The original examination worker
// stays frozen. Ordinary decisions dispatch to its exact same search routine.
#include "wpk9_river/solver.hpp"
#include "hu/decision.hpp"
#include <cstdlib>
#include <iostream>
#include <set>

namespace {
using namespace wpk2;
using hu::Json;
void require(bool x,const char* message){if(!x)throw std::invalid_argument(message);}
int number(const Json& x){
    require(x.is_number_integer()&&x>=0&&x<=2147483647,"invalid integer");
    return x.get<int>();
}
Json respond(const look::Bundle& model,const Json& q){
    const auto start=look::Clock::now();
    require(q.at("op")=="decide"&&q.size()==16+q.count("request_id")+q.count("continuation")&&
        q.value("continuation","blueprint")=="blueprint","expected one public decision");
    int sb=number(q.at("sb")),bb=number(q.at("bb")),seed=number(q.at("seed"));
    int ms=number(q.at("budget_ms")),iter=number(q.at("iterations"));
    require(sb==3&&bb==6&&q.at("allocation")=="proportional"&&q.at("rounding")=="floor"&&
        ms>=1&&ms<=2400&&iter>=1&&iter<=1000000,"unsupported limits");
    const auto& profile=q.at("profile");
    const auto& mode=q.at("mode");
    int ante=profile=="wpk9-each-1sb"?3:profile=="wpk9-each-1bb"?6:0;
    int fee=mode=="flop_only"?0:mode=="every_hand"?1:mode=="fixed100"?2:-1;
    require(ante&&fee>=0,"unsupported rule");
    int panel=(ante==6?3:0)+fee;
    Start initial{{},Seats(511),number(q.at("button")),sb,bb,ante};
    const auto& chips=q.at("stack");
    require(chips.is_array()&&chips.size()==9,"expected nine stacks");
    for(int i=0;i<9;++i)initial.stack[i]=number(chips[i]);
    Betting s(initial);
    Path p;
    look::History history;
    const auto& line=q.at("actions");
    require(line.is_array()&&line.size()<=2048,"invalid history");
    for(const auto& row:line){
        require(!s.done()&&row.is_array()&&row.size()==2&&number(row[0])==s.actor,"wrong turn");
        auto action=hu::parse_action(row[1].get<std::string>());
        history.push_back({s,p,action});
        p.add(s,action);
        s.act(s.actor,action);
    }
    require(!s.done()&&number(q.at("seat"))==s.actor,"expected seat to act");
    auto priv=hu::parse_cards(q.at("hole").get<std::string>());
    auto b=hu::parse_cards(q.at("board").get<std::string>());
    require(priv.size()==2&&int(b.size())==(s.street?s.street+2:0),"wrong visible cards");
    std::bitset<52> seen;
    for(const auto* cards:{&priv,&b})for(int c:*cards){
        require(!seen[c],"duplicate card");
        seen.set(c);
    }
    Hand h{priv[0],priv[1]};
    Advice a(model.value,s,p,h,b,panel);
    auto& m=a.menu;
    const double u=seed*0x1p-31;
    auto original=choose(a.prob,u);
    river::Readout details;
    auto r=river::search(model,s,p,history,h,b,panel,iter,
        {start+std::chrono::milliseconds(ms)},a,details);
    int selected=choose(a.prob,u);
    Json out={{"action",hu::token(m.move[selected])},{"actor",s.actor},{"panel",panel},
        {"pot",s.pot},{"call",m.call},{"call_dominated",m.dominated},{"guard",a.guard},
        {"insurance","excluded"},{"method",r.accepted?"wpk2_resolve":"wpk2_net"},
        {"iterations",r.samples},{"limited",r.limited},
        {"refinement",{{"source","wpk2_river"},{"network_count",model.value.nets.size()},
          {"checksum",std::to_string(model.value.digest)},{"bundle",std::to_string(model.digest)}}},
        {"experiment",{{"searched",r.attempted},{"adopted",r.accepted},{"changed",original!=selected},
          {"trigger",!r.attempted?"skip":details.hands?"river_game":r.enumerated?"terminal":
                     s.street?"postflop":"preflop"}}}};
    if(s.can_raise())out["raise_to"]={s.min_to(),s.max_to()};
    if(r.attempted)out["search"]={{"enumeration",r.enumerated},{"trials",r.trials},
        {"weight",r.accepted?r.fraction:0.f},{"mode_change",r.changed},
        {"effective_combos",r.effective},{"field_mass",r.field}};
    for(int i=0;i<=fold;++i)if(m.ok[i]){
        out["actions"].push_back(hu::token(m.move[i]));
        out["prob"].push_back(a.prob[i]);
        out["ev_chips"].push_back(i==fold?0.f:a.raw[i]*m.scale);
        out["score_chips"].push_back(a.scores[i]*m.scale);
        if(r.attempted){
            out["search"]["payoff_chips"].push_back(r.mean[i]*m.scale);
            out["search"]["paired_se_chips"].push_back(r.error[i]*m.scale);
        }
    }
    if(details.hands)out["river_game"]={
        {"holdings",details.hands},{"public_nodes",details.nodes},{"cycles",details.turns},
        {"observed_since_root",details.prior_moves},{"model_probability",details.prior_mass},
        {"mass_disjoint",details.normalizer},{"counterfactual_reach",details.other_reach},
        {"own_reach",details.own_reach},{"against_fitted",details.fit},
        {"against_adversary",details.defense},{"restricted_lower",details.lower},
        {"restricted_upper",details.upper},{"restricted_EV",details.expected}};
    if(s.street)out["made_against_random"]={a.view.made.win,a.view.made.tie,a.view.made.lose};
    if(q.contains("request_id"))out["request_id"]=number(q.at("request_id"));
    out["elapsed_ms"]=std::chrono::duration<double,std::milli>(look::Clock::now()-start).count();
    return out;
}
}
int main(int argc,char** argv)try{
    const char* file=argc>=2?argv[1]:std::getenv("WPK9_PREFLOP_FILE");
    require(argc<=2&&file&&*file,"expected WEIGHTS");
    look::Bundle model(file);
    for(std::string line;std::getline(std::cin,line);){
        try{
            require(line.size()<=262144,"request too large");
            std::set<std::string> keys;
            auto q=Json::parse(line,[&](int depth,Json::parse_event_t e,Json& v){
                require(depth<=4,"nested input");
                if(e==Json::parse_event_t::key)
                    require(depth==1&&keys.insert(v.get<std::string>()).second,"unknown or duplicate field");
                return true;
            });
            std::cout<<respond(model,q).dump()<<std::endl;
        }catch(const std::exception&){std::cout<<"{\"error\":\"invalid public decision\"}"<<std::endl;}
    }
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
