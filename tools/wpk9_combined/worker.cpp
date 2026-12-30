// One solver call per decision, including in history-aware modes. The
// simulator supplies only the public counters of already completed hands.
#include "wpk9_field/public.hpp"
#include "wpk9_table/network.hpp"
#include <cstdlib>

namespace {
using namespace wpk2;
using field::require;
using field::integer;
using hu::Json;

std::string env(const char* k) {
    const char* v=std::getenv(k);
    require(v&&*v);
    return v;
}
struct Player {
    look::Bundle model{env("WPK9_PREFLOP_FILE")};
    history::Conditioning prior{env("WPK9_HISTORY_FILE")};
    std::optional<table::Ensemble> pre;
    table::Pricing price{};
    int heads,multi;
    Player(){
        auto v=Json::parse(env("WPK9_ADAPT"));
        require(v.is_array()&&v.size()==3);
        heads=integer(v[0]);multi=integer(v[1]);
        require(heads<=1000&&multi<=1000&&v[2].is_boolean());
        if(v[2].get<bool>()){
            pre.emplace(env("WPK9_TABLE_FILE"));
            auto a=Json::parse(env("WPK9_TABLE_PRICING"));
            require(a.is_array()&&a.size()==4);
            price={a[0],a[1],a[2],a[3]};
            price.check();
        }
    }
    Json decide(const Json& q)const{
        require(q.size()==19&&q.at("op")=="observed");
        return field::public_view(q,[&](const Betting& s,const Path& path,
          const look::History& frames,Hand h,const Board& b,int it,int seed,int ms,
          look::Clock::time_point start)->Json{
            const int done=integer(q.at("completed"));
            const auto& rows=q.at("counts");
            require(rows.is_array()&&rows.size()==9);
            field::Records counts{};
            for(int a=0;a<9;++a){
                auto& xy=counts[a].xy;
                const auto& row=rows[a];
                require(row.is_array()&&row.size()==xy.size());
                for(size_t i=0;i<xy.size();++i){
                    require(row[i].is_number());
                    xy[i]=row[i].get<double>();
                    if(a==s.actor||!done)require(xy[i]==0);
                }
                require(xy[0]<=done+1e-6);
                counts[a].features();
            }
            Advice answer(model.value,s,path,h,b,0);
            const Menu& m=answer.menu;
            const auto initial=choose(answer.prob,seed*0x1p-31);
            const bool hu=s.live.count()==2;
            const int weight=done>=10?(hu?heads:multi):0;
            look::Study study;
            int known=0;
            const char* route="base";
            if(field::strength(model.opt,s,path,answer)){
                const look::Deadline deadline{start+std::chrono::milliseconds(ms)};
                const field::Table rivals(s,model,prior,counts,weight*.001f);
                known=rivals.known;
                // Conditioning changes only the likelihood used for the
                // actual search. No second, static pass is needed.
                if(known){
                    study=field::solve(model,rivals,s,path,frames,h,b,it,deadline,answer);
                    route=hu?"heads":"multi";
                }else{
                    study=look::polish(model,s,path,frames,h,b,0,it,deadline,answer);
                    route="static";
                }
                require(study.attempted);
                if(study.limited)route="limited";
            }else if(pre&&table::eligible(s,path,m)){
                const auto x=table::context(s,path,answer.view,m,counts,false);
                answer.prob=table::Estimate(pre->eval(x)).mix(answer.prob,m.ok,price);
                route="table";
            }
            const auto k=choose(answer.prob,seed*0x1p-31);
            Json moves=Json::array(),prob=Json::array();
            for(int i=0;i<=fold;++i)if(m.ok[i]){
                moves.push_back(hu::token(m.move[i]));
                prob.push_back(answer.prob[i]);
            }
            Json out={{"actor",s.actor},{"pot",s.pot},{"call",m.call},
                {"actions",moves},{"prob",prob},{"action",hu::token(m.move[k])},
                {"initial",hu::token(m.move[initial])},{"route",route},{"known",known},
                {"request_id",integer(q.at("request_id"))},{"iterations",study.samples},
                {"method",study.accepted?"wpk2_resolve":"wpk2_net"},{"panel",0},
                {"limited",study.limited},{"guard",answer.guard},
                {"refinement",{{"source","combined"},{"bundle",std::to_string(model.digest)}}},
                {"experiment",{{"searched",study.attempted},{"adopted",study.accepted},
                   {"changed",initial!=k},{"trigger",route}}},
                {"elapsed_ms",std::chrono::duration<double,std::milli>(look::Clock::now()-start).count()}};
            if(s.can_raise())out["raise_to"]={s.min_to(),s.max_to()};
            return out;
        });
    }
};
}
int main()try{
    const Player player;
    return field::serve([&](const Json& q){return player.decide(q);});
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
