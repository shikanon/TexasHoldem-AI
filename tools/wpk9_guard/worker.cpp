// Evaluate a proposed policy on fresh common worlds. This evaluator never
// receives the proposal, subsequent actions, opponents' cards or hand results.
// Use separate draws and a different model from the V2 proposer: start with
// active's conditioned field, fading stale evidence for each changed player.
#include "wpk9_field/public.hpp"
#include <cstdlib>

namespace {
using namespace wpk2;
using namespace wpk2::look;
using field::integer;
using field::require;
using hu::Json;

std::string env(const char* key){
    auto v=std::getenv(key);
    require(v&&*v);
    return v;
}
double unitValue(const Json& x){
    require(x.is_number());
    const auto v=x.get<double>();
    require(v>=0&&v<=1);
    return v;
}

struct Judge {
    Bundle base{env("WPK9_PREFLOP_FILE")};
    history::Conditioning prior{env("WPK9_HISTORY_FILE")};
    Json evaluate(const Json& q)const{
        require(q.size()==21&&q.at("op")=="guard");
        return field::public_view(q,[&](const Betting& s,const Path& p,
                const History& frames,Hand h,const Board& b,int it,int,int ms,
                Clock::time_point start)->Json{
            require(s.street>0&&s.live.count()>=3);
            const Deadline timer{start+std::chrono::milliseconds(ms)};
            const auto id=integer(q.at("request_id"));
            auto stop=[&](){return Json{{"request_id",id},{"limited",true}};};
            const auto& rows=q.at("counts");
            const auto& trust=q.at("trust");
            const auto& change=q.at("change");
            for(const auto *v:{&rows,&trust,&change})require(v->is_array()&&v->size()==9);
            const Menu menu(s,p,0);
            int mode=-1;
            Json tokens=Json::array();
            for(int k=0;k<=fold;++k)if(menu.ok[k]){
                const auto token=hu::token(menu.move[k]);
                tokens.push_back(token);
                if(q.at("modeAction")==token)mode=k;
            }
            require(mode>=0);
            field::Table table(base);
            Deck deck(h,b);
            const auto streets=public_prefixes(b);
            std::vector<Range> ranges;
            ranges.reserve(s.live.count()-1);
            for(int j=0;j<9;j++){
                const auto seat=(s.actor+j)%9;
                const double t=unitValue(trust[seat]),d=unitValue(change[seat]);
                history::Counter record{};
                const auto& row=rows[seat];
                require(row.is_array()&&row.size()==record.xy.size());
                for(size_t k=0;k<record.xy.size();k++){
                    require(row[k].is_number());
                    record.xy[k]=row[k].get<double>();
                    require(record.xy[k]>=0&&(!j?record.xy[k]==0:true));
                }
                const auto features=record.features();
                if(!j){require(t==0&&d==0);continue;}
                if(!s.live[seat])continue;
                if(t>0&&d<1){
                    require(record.xy[0]>0);
                    auto& model=table.models[seat].emplace(base);
                    prior.condition(model,features,float((.48+.52*t)*(1-d)));
                    table.bySeat[seat]=&model;
                }
                if(!ranges.emplace_back().infer(seat,*table.bySeat[seat],deck,frames,streets,0,timer))
                    return stop();
            }
            const int target=std::min(it,int(base.opt.samples));
            if(target<16||timer.expired())return stop();
            // Independent of the action draw and of both policy searches.
            Draws draws{0x79e143d5b620adull};
            Study study;
            std::array<double,6> total{},square{};
            for(int sample=0;sample<target;sample++){
                if(!(sample&7)&&timer.expired())return stop();
                World world;
                if(!world.sample(s.actor,h,b,deck,ranges,draws,study))return stop();
                std::array<double,6> value{}; // fold is zero from this node
                for(int k=0;k<actions;k++)if(menu.ok[k])
                    value[k]=field::play(world,base,table.bySeat,s,p,menu.move[k],nullptr)/double(menu.scale);
                for(int k=0;k<=fold;k++)if(menu.ok[k]){
                    total[k]+=value[k];
                    const auto gap=value[k]-value[mode];
                    square[k]+=gap*gap;
                }
            }
            if(timer.expired())return stop();
            Json scores=Json::array(),errors=Json::array();
            const double n=target;
            for(int k=0;k<=fold;k++)if(menu.ok[k]){
                const auto diff=total[k]-total[mode];
                scores.push_back(total[k]/n);
                errors.push_back(std::sqrt(std::max(0.,square[k]-diff*diff/n)/(n*(n-1))));
            }
            return {{"request_id",id},{"limited",false},{"actions",tokens},
                    {"scores",scores},{"errors",errors},{"samples",target}};
        });
    }
};
}
int main()try{
    const Judge judge;
    return field::serve([&](const Json& q){return judge.evaluate(q);});
}catch(const std::exception&){return 1;}
