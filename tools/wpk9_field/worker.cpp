// Optional second opinion on an already searched multiway decision.
#include "wpk9_field/public.hpp"
#include <cstdlib>

namespace {
using namespace wpk2;
using field::require;
using field::integer;
using hu::Json;
Json decide(const look::Bundle& base,const history::Conditioning& ctx,const Json& q){
    require(q.is_object()&&q.size()==19&&q.at("op")=="field");
    return field::public_view(q,[&](const Betting& s,const Path& p,const look::History& frames,
          Hand h,const Board& board,int it,int seed,int ms,look::Clock::time_point started)->Json{
        const int weight=integer(q.at("weight"));
        require(s.live.count()>=3&&ms<=1000&&weight<=1000);
        const auto& seats=q.at("counts");
        require(seats.is_array()&&seats.size()==9);
        field::Records records{};
        for(int a=0;a<9;++a){
            if(a==s.actor||!s.live[a]){require(seats[a].is_null());continue;}
            auto& data=records[a].xy;
            require(seats[a].is_array()&&seats[a].size()==data.size());
            for(size_t i=0;i<data.size();++i){
                require(seats[a][i].is_number());
                data[i]=seats[a][i].get<double>();
            }
            records[a].features();
        }
        const field::Table table(s,base,ctx,records,weight*.001f);
        Advice r(base.value,s,p,h,board,0);
        const auto result=field::solve(base,table,s,p,frames,h,board,it,
            {started+std::chrono::milliseconds(ms)},r);
        const int index=choose(r.prob,seed*0x1p-31);
        Json moves=Json::array(),prob=Json::array();
        for(int k=0;k<=fold;++k)if(r.menu.ok[k]){
            moves.push_back(hu::token(r.menu.move[k]));
            prob.push_back(r.prob[k]);
        }
        const auto elapsed=std::chrono::duration<double,std::milli>(look::Clock::now()-started).count();
        return {{"request_id",integer(q.at("request_id"))},{"actor",s.actor},{"pot",s.pot},{"call",s.call()},
                {"actions",moves},{"action",hu::token(r.menu.move[index])},{"prob",prob},
                {"accepted",result.accepted},{"limited",result.limited},{"samples",result.samples},
                {"field",result.field},{"effective",result.effective},{"trials",result.trials},
                {"known",table.known},{"elapsed_ms",elapsed}};
    });
}
}
int main()try{
    const char* model=std::getenv("WPK9_PREFLOP_FILE");
    const char* stats=std::getenv("WPK9_HISTORY_FILE");
    require(model&&*model&&stats&&*stats);
    const look::Bundle base(model);
    const history::Conditioning ctx(stats);
    require(base.likelihood.digest==ctx.actor);
    return field::serve([&](const auto& q){return decide(base,ctx,q);});
}catch(const std::exception& e){std::cerr<<e.what()<<std::endl;return 1;}
