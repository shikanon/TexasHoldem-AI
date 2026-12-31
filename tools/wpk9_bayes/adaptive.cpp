// Isolated research variant of the frozen fusion worker. No age gate.
// Keep the original reference search, legal menu and local loss limits.
#include "wpk9_field/public.hpp"
#include "wpk9_table/network.hpp"
#include "wpk9_fusion/protect.hpp"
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
    table::Ensemble pre{env("WPK9_TABLE_FILE")};
    table::Pricing price{};
    Player(){
        auto p=Json::parse(env("WPK9_TABLE_PRICING"));
        require(p.is_array()&&p.size()==4);
        price={p[0],p[1],p[2],p[3]};
        price.check();
    }
    Json decide(const Json& q)const{
        require(q.size()==20&&q.at("op")=="adaptive");
        return field::public_view(q,[&](const Betting& s,const Path& path,
          const look::History& frames,Hand h,const Board& b,int it,int seed,int ms,
          look::Clock::time_point start)->Json{
            const int done=integer(q.at("completed"));
            const auto& rows=q.at("counts");
            const auto& trust=q.at("trust");
            const auto rules=fusion::limits(1);
            require(rows.is_array()&&rows.size()==9&&trust.is_array()&&trust.size()==9);
            field::Records counts{};
            fusion::Strength strength{};
            for(int a=0;a<9;++a){
                auto& xy=counts[a].xy;
                const auto& row=rows[a];
                require(row.is_array()&&row.size()==xy.size()&&trust[a].is_number());
                auto& t=strength[a];
                t=trust[a].get<double>();
                require(t>=0&&t<=1);
                for(size_t i=0;i<xy.size();++i){
                    require(row[i].is_number());
                    xy[i]=row[i].get<double>();
                    if(a==s.actor||!done)require(xy[i]==0);
                }
                require(xy[0]<=done+1e-6&&(!t||(done>0&&a!=s.actor)));
                counts[a].features();
            }
            const look::Deadline deadline{start+std::chrono::milliseconds(ms)};
            Advice anchor(model.value,s,path,h,b,0),candidate=anchor;
            const Menu& m=anchor.menu;
            const auto initial=choose(anchor.prob,seed*0x1p-31);
            const double conf=fusion::confidence(s,path,strength);
            const bool search=field::strength(model.opt,s,path,anchor)>0;
            look::Study reference,study;
            int known=0;
            // Model-score difference and a noise proxy in the same units.
            double gain=0,noise=0;
            std::string route="base";
            if(search){
                reference=look::polish(model,s,path,frames,h,b,0,it,deadline,anchor);
                require(reference.attempted);
                route="static";
                if(conf>0&&!reference.limited){
                    field::Table rivals(model);
                    for(int i=0;i<9;++i)if(i!=s.actor&&s.live[i]&&strength[i]>0){
                        auto& response=rivals.models[i].emplace(model);
                        prior.condition(response,counts[i].features(),float(.48+.52*strength[i]));
                        rivals.bySeat[i]=&response;
                        ++rivals.known;
                    }
                    known=rivals.known;
                    require(known>0);
                    study=field::solve(model,rivals,s,path,frames,h,b,it,deadline,candidate);
                    require(study.attempted);
                    // Paired rollout errors relative to the same mode. Sum
                    // absolute contributions as covariance is not available.
                    for(int k=0;k<=fold;k++)if(m.ok[k]){
                        const double d=double(candidate.prob[k])-anchor.prob[k];
                        gain+=d*candidate.scores[k];
                        noise+=std::abs(d)*study.fraction*study.error[k];
                    }
                    route=s.live.count()==2?"heads":"multi";
                }
            }else if(conf>0&&rules.preflop&&table::eligible(s,path,m)){
                // Shrink sparse or recently invalidated seats separately.
                for(int i=0;i<9;++i){
                    if(strength[i]>0&&s.live[i]&&s.actor!=i)++known;
                    for(auto& x:counts[i].xy)x*=std::sqrt(strength[i]);
                }
                auto x=table::context(s,path,anchor.view,m,counts,false);
                const auto predictions=pre.eval(x);
                const table::Estimate estimate(predictions);
                candidate.prob=estimate.mix(anchor.prob,m.ok,price);
                // Preserve correlations across actions within each member.
                std::array<double,3> advantages{};
                for(int k=0;k<=fold;++k)if(m.ok[k]){
                    const double d=double(candidate.prob[k])-anchor.prob[k];
                    gain+=d*(estimate.gain[k]-price.risk*estimate.down[k]);
                    if(k==fold)continue;
                    for(int j=0;j<3;++j){
                        const auto& z=predictions[j];
                        const double q=k?.45*z[k]+.55*(z[0]+z[5+k]):z[k];
                        advantages[j]+=d*(q-price.risk*std::max(0.f,z[10+k]));
                    }
                }
                for(double v:advantages)noise+=(v-gain)*(v-gain)/2;
                noise=std::sqrt(noise);
                route="table";
            }
            bool limited=reference.limited||study.limited;
            if(limited)route="limited";
            const bool use=known&&!limited&&(route=="table"||study.accepted);
            if(!use)candidate.prob=anchor.prob;
            // Shrink a positive advantage by signal/(signal + noise).
            // These are model estimates, not a bound on true game value.
            const double support=use&&gain>0?gain*gain/(gain*gain+noise*noise):0;
            require(std::isfinite(gain)&&std::isfinite(noise)&&support>=0&&support<=1);
            const fusion::Blend mix(m,anchor.prob,candidate.prob,anchor.scores,rules,conf*support);
            auto draw=seed*0x1p-31;
            const auto k=choose(mix.result,draw),base=choose(anchor.prob,draw);
            Json moves=Json::array(),prob=Json::array(),referenceProb=Json::array(),response=Json::array();
            for(int i=0;i<=fold;++i)if(m.ok[i]){
                moves.push_back(hu::token(m.move[i]));
                prob.push_back(mix.result[i]);
                referenceProb.push_back(anchor.prob[i]);
                response.push_back(candidate.prob[i]);
            }
            Json out={{"actor",s.actor},{"pot",s.pot},{"call",m.call},
                {"actions",moves},{"prob",prob},{"action",hu::token(m.move[k])},
                {"initial",hu::token(m.move[initial])},{"route",route},{"known",known},
                {"request_id",integer(q.at("request_id"))},{"iterations",study.samples+reference.samples},
                {"method",reference.accepted?"wpk2_resolve":"wpk2_net"},{"panel",0},
                {"limited",limited},{"guard",anchor.guard},
                {"fusion",{{"base",hu::token(m.move[base])},{"reference",referenceProb},{"response",response},
                   {"confidence",conf},{"gain",gain},{"noise",noise},{"support",support},{"weight",mix.weight},{"tv",mix.tv},{"tvBudget",mix.tvBudget},
                   {"cost",mix.regret},{"costBudget",mix.costBudget},{"protected",mix.capped},
                   {"considered",use},{"staticSamples",reference.samples},{"responseSamples",study.samples}}},
                {"refinement",{{"source","fusion"},{"bundle",std::to_string(model.digest)}}},
                {"experiment",{{"searched",reference.attempted},{"adopted",reference.accepted},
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
