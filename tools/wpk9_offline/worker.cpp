// Confidence-weighted opponent model with a separate protected reference
// policy on the same public state. No public statistics persist here.
#include "wpk9_field/public.hpp"
#include "value.hpp"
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
        require(q.size()==23&&q.at("op")=="offline");
        return field::public_view(q,[&](const Betting& s,const Path& path,
          const look::History& frames,Hand h,const Board& b,int it,int seed,int ms,
          look::Clock::time_point start)->Json{
            const int done=integer(q.at("completed"));
            const auto& rows=q.at("counts");
            const auto& trust=q.at("trust");
            const auto rules=fusion::limits(1);
            const auto& intensity=q.at("pressure");
            require(intensity.is_array()&&intensity.size()==9);
            fusion::Strength pressure{},uncertainty{};
            const auto& estimate=q.at("forecast");
            require(estimate.is_array()&&estimate.size()==9&&q.at("reserve").is_boolean());
            const bool reserve=q.at("reserve").get<bool>();
            std::array<std::array<float,2>,9> centered{};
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
                require(intensity[a].is_number());
                pressure[a]=intensity[a].get<double>();
                require(pressure[a]>=0&&pressure[a]<=t);
                for(size_t i=0;i<xy.size();++i){
                    require(row[i].is_number());
                    xy[i]=row[i].get<double>();
                    if(a==s.actor||!done)require(xy[i]==0);
                }
                require(xy[0]<=done+1e-6&&(!t||(done>0&&a!=s.actor&&xy[0]>0)));
                counts[a].features();
                const auto& f=estimate[a];
                require(f.is_array()&&f.size()==3);
                for(const auto& number:f)require(number.is_number());
                const double paid=f[0],raise=f[1],u=f[2];
                require(0<=raise&&raise<=paid&&paid<=1&&0<=u&&u<=1);
                require(t>0?(paid>0&&raise>0):(paid==0&&raise==0&&u==0));
                uncertainty[a]=u;
                centered[a]={float(3*(paid-.35)),float(3*(raise-.21))};
            }
            const look::Deadline deadline{start+std::chrono::milliseconds(ms)};
            Advice anchor(model.value,s,path,h,b,0),candidate=anchor;
            const Menu& m=anchor.menu;
            const auto initial=choose(anchor.prob,seed*0x1p-31);
            const double conf=fusion::confidence(s,path,strength);
            const bool search=field::strength(model.opt,s,path,anchor)>0;
            look::Study reference,study;
            offline::Value delta;
            int known=0;
            std::string route="base";
            if(search){
                reference=look::polish(model,s,path,frames,h,b,0,it,deadline,anchor);
                require(reference.attempted);
                route="static";
                if(conf>0&&!reference.limited){
                    field::Table rivals(model);
                    for(int i=0;i<9;++i)if(i!=s.actor&&s.live[i]&&strength[i]>0){
                        auto& response=rivals.models[i].emplace(model);
                        auto v=counts[i].features();
                        // Directly supply the two posterior means, keeping
                        // the original opportunity and other input channels.
                        v[0]=centered[i][0];v[2]=centered[i][1];
                        prior.condition(response,v,float(.48+.52*strength[i]));
                        rivals.bySeat[i]=&response;
                        ++rivals.known;
                    }
                    known=rivals.known;
                    require(known>0);
                    study=field::solve(model,rivals,s,path,frames,h,b,it,deadline,candidate);
                    require(study.attempted);
                    if(study.accepted)delta=offline::searchValue(study,anchor.prob,candidate.prob);
                    route=s.live.count()==2?"heads":"multi";
                }
            }else if(conf>0&&rules.preflop&&table::eligible(s,path,m)){
                // Preserve the original exposure scaling on ancillary fields.
                for(int i=0;i<9;++i){
                    if(strength[i]>0&&s.live[i]&&s.actor!=i)++known;
                    for(auto& x:counts[i].xy)x*=std::sqrt(strength[i]);
                }
                auto x=table::context(s,path,anchor.view,m,counts,false);
                for(int offset=1;offset<9;++offset){
                    int a=(s.actor+offset)%9;
                    if(strength[a]>0){
                        x.seats[offset-1][0]=centered[a][0];
                        x.seats[offset-1][1]=centered[a][1];
                    }
                }
                // Reduce the downside penalty in the learned table model only
                // for predictable active opponents still in the pot. The outer
                // reference, regret and movement caps remain unchanged.
                const auto edge=float(fusion::confidence(s,path,pressure));
                auto value=price;
                value.risk*=1.f-.63f*edge;
                value.prior*=1.f-.55f*edge;
                value.temperature=std::max(.005f,value.temperature*(1.f-.25f*edge));
                value.check();
                const auto predictions=pre.eval(x);
                candidate.prob=table::Estimate(predictions).mix(anchor.prob,m.ok,value);
                delta=offline::tableValue(predictions,anchor.prob,candidate.prob);
                route="table";
            }
            bool limited=reference.limited||study.limited;
            if(limited)route="limited";
            const bool use=known&&!limited&&(route=="table"||study.accepted);
            if(!use)candidate.prob=anchor.prob;
            // Uncertainty changes how far to depart from the reference.
            // It never multiplies the first-action forecasts a second time.
            const double u=fusion::confidence(s,path,uncertainty);
            const double exposure=double(m.pot)/(m.pot+120.)+double(m.call)/(m.pot+m.call);
            const double riskPrice=route=="table"?price.risk:model.opt.risk;
            const double support=reserve&&use?
                delta.scale(m.pot,m.call,int(s.live.count())-1,riskPrice):1.;
            const double scale=reserve?support/(1.+u*exposure):1.;
            const double bbFactor=double(m.scale)/6; // room 0 only
            const fusion::Blend mix(m,anchor.prob,candidate.prob,anchor.scores,rules,use?conf*scale:0);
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
                   {"confidence",conf},{"riskScale",scale},{"weight",mix.weight},{"tv",mix.tv},{"tvBudget",mix.tvBudget},
                   {"valueScale",support},{"valueEdge",use?Json(delta.edge*bbFactor):Json(nullptr)},
                   {"valueSpread",use?Json(delta.spread*bbFactor):Json(nullptr)},
                   {"cost",mix.regret},{"costBudget",mix.costBudget},{"protected",mix.capped},
                   {"considered",use},{"staticSamples",reference.samples},{"responseSamples",study.samples}}},
                {"refinement",{{"source","offline"},{"bundle",std::to_string(model.digest)}}},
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
