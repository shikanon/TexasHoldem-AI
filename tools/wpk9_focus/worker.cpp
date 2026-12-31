// Independent room-0 preflop evaluation of a legal action menu. This
// process sees neither candidate probabilities nor other players' hands.
#include "wpk9_field/public.hpp"
#include <cstdlib>

namespace {
using namespace wpk2;
using namespace wpk2::look;
using field::integer;
using field::require;
using hu::Json;

std::string env(const char* key){
    auto s=std::getenv(key);
    require(s&&*s);
    return s;
}
double unitValue(const Json& x){
    require(x.is_number());
    const double v=x.get<double>();
    require(v>=0&&v<=1);
    return v;
}
struct Judge {
    Bundle base{env("WPK9_PREFLOP_FILE")};
    history::Conditioning prior{env("WPK9_HISTORY_FILE")};

    Json evaluate(const Json& q)const{
        require(q.size()==21&&q.at("op")=="focus"&&q.at("board")==""&&q.at("modeAction").is_string());
        return field::public_view(q,[&](const Betting& s,const Path& p,
                const History& frames,Hand h,const Board& b,int it,int,int ms,
                Clock::time_point start)->Json{
            require(!s.street&&s.live.count()>=2);
            const Deadline timer{start+std::chrono::milliseconds(ms)};
            const int id=integer(q.at("request_id"));
            const auto stop=[&](){return Json{{"request_id",id},{"limited",true}};};
            const Menu menu(s,p,0);
            int mode=-1;
            Json tokens=Json::array();
            for(int k=0;k<=fold;k++)if(menu.ok[k]){
                const auto token=hu::token(menu.move[k]);
                if(q.at("modeAction")==token)mode=k;
                tokens.push_back(token);
            }
            require(mode>=0);
            const auto& counts=q.at("counts");
            const auto& trust=q.at("trust");
            const auto& change=q.at("change");
            for(const auto* x:{&counts,&trust,&change})require(x->is_array()&&x->size()==9);
            field::Table table(base);
            for(int i=0;i<9;i++){
                const auto t=unitValue(trust[i]),d=unitValue(change[i]);
                const auto& row=counts[i];
                history::Counter record;
                require(row.is_array()&&row.size()==record.xy.size());
                for(size_t k=0;k<record.xy.size();k++){
                    require(row[k].is_number());
                    record.xy[k]=row[k].get<double>();
                    require(record.xy[k]>=0&&(i!=s.actor||record.xy[k]==0));
                }
                const auto features=record.features();
                if(i==s.actor){require(!t&&!d);continue;}
                require(!t||record.xy[0]>0);
                if(!s.live[i]||!t||d==1)continue;
                auto& model=table.models[i].emplace(base);
                prior.condition(model,features,float((.48+.52*t)*(1-d)));
                table.bySeat[i]=&model;
            }

            const int target=std::min({it,int(base.opt.samples),384});
            if(target<16||timer.expired())return stop();
            const Deck deck(h,b);
            const auto streets=public_prefixes(b);
            std::vector<Range> ranges;
            ranges.reserve(s.live.count()-1);
            for(int j=1;j<9;j++){
                const int i=(s.actor+j)%9;
                if(s.live[i]&&!ranges.emplace_back().infer(i,*table.bySeat[i],deck,frames,streets,0,timer))
                    return stop();
            }
            // Separate from both proposer and V4 draws. Never use the
            // action seed to price the policy that will consume that seed.
            Draws draws{0xab1cd247dd30e1ULL};
            Study study;
            std::array<double,6> total{},square{};
            for(int sample=0;sample<target;++sample){
                if(timer.expired())return stop();
                World world;
                // A crowded preflop table often needs more than the
                // sampler's 128 attempts. Retry entire assignments only,
                // never lock an earlier seat's cards after a collision.
                for(int batch=1;!world.sample(s.actor,h,b,deck,ranges,draws,study);++batch)
                    if(batch>=32||timer.expired())return stop();
                std::array<double,6> values{};
                // field::play settles main and side pots under room-0 fees.
                // Subtract sunk cost from the decision by valuing folds at 0.
                for(int k=0;k<actions;k++)if(menu.ok[k])
                    values[k]=field::play(world,base,table.bySeat,s,p,menu.move[k],nullptr)/double(menu.scale);
                for(int k=0;k<=fold;k++)if(menu.ok[k]){
                    total[k]+=values[k];
                    const double gap=values[k]-values[mode];
                    square[k]+=gap*gap;
                }
            }
            if(timer.expired())return stop();
            const double n=target;
            Json scores=Json::array(),errors=Json::array();
            for(int k=0;k<=fold;k++)if(menu.ok[k]){
                const double diff=total[k]-total[mode];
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
