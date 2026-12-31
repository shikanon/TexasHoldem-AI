// Confidence-weighted opponent model with a separate protected reference
// policy on the same public state. No public statistics persist here.
#include "wpk9_field/public.hpp"
#include "wpk9_table/network.hpp"
#include "continuation.hpp"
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
// A probe is evaluated immediately before the relevant action. For players
// still to act we complete only this street on a hypothetical flat line.
// That gives inputs to the old conditioning layer, not an estimate of EV.
// Only the full native rollout may select future moves to price a branch.
Json probes(const Betting& root,const look::History& past){
    Json out=Json::array();
    unsigned seen=0;
    int street=0,raises=0,calls=0;
    auto append=[&](const Betting& s,Action move){
        if(s.street!=street){street=s.street;seen=raises=calls=0;}
        const auto a=s.actor;
        if(root.live[a]&&a!=root.actor&&(s.call()||s.can_raise()))
            out.push_back({a,street,raises,calls,bool(seen&(1u<<a)),s.call(),s.pot,
                           s.can_raise(),int(s.live.count())});
        seen|=1u<<a;
        raises+=move.kind==Kind::Raise;
        calls+=move.kind==Kind::Call;
    };
    for(const auto& f:past)append(f.state,f.move);
    Betting state=root;
    while(!state.done()&&state.street==root.street){
        Action move{state.call()?Kind::Call:Kind::Check};
        append(state,move);
        state.act(state.actor,move);
    }
    return out;
}

// Keep the original feature scale and its exposure channels. Use equal
// weight on the historical estimate and the local action-probability prior.
// -1 is an unavailable opportunity. Never reinterpret it as a fold.
struct Local {
    std::array<float,9> rate{};
    explicit Local(const Json& src){
        require(src.is_array()&&src.size()==9);
        for(size_t k=0;k<rate.size();k++){
            require(src[k].is_number());
            rate[k]=src[k].get<float>();
            require(rate[k]==-1||(rate[k]>=0&&rate[k]<=1));
        }
    }
    void apply(float& feature,int j)const{
        constexpr float base[]={.35f,.21f,.23f,.51f,.16f,.25f,.40f,.45f,.12f};
        if(rate[j]>=0)feature=std::lerp(feature,3*(rate[j]-base[j]),.5f);
    }
};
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
        const bool probing=q.at("op")=="probes";
        require((probing&&q.size()==17)||(q.size()==23&&q.at("op")=="context"));
        return field::public_view(q,[&](const Betting& s,const Path& path,
          const look::History& frames,Hand h,const Board& b,int it,int seed,int ms,
          look::Clock::time_point start)->Json{
            if(probing)return {{"request_id",integer(q.at("request_id"))},{"probes",probes(s,frames)}};
            const int done=integer(q.at("completed")),version=integer(q.at("version"));
            const auto& local=q.at("local");
            require(version>=1&&version<=3&&local.is_array()&&local.size()==9);
            context::Trace diag{};
            const auto& rows=q.at("counts");
            const auto& trust=q.at("trust");
            const auto rules=fusion::limits(1);
            const auto& intensity=q.at("pressure");
            require(intensity.is_array()&&intensity.size()==9);
            fusion::Strength pressure{};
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
                const Local rates(local[a]);
                if(!t)for(float v:rates.rate)require(v==-1);
            }
            const look::Deadline deadline{start+std::chrono::milliseconds(ms)};
            Advice anchor(model.value,s,path,h,b,0),candidate=anchor;
            const Menu& m=anchor.menu;
            const auto initial=choose(anchor.prob,seed*0x1p-31);
            const double conf=fusion::confidence(s,path,strength);
            const bool search=field::strength(model.opt,s,path,anchor)>0;
            look::Study reference,study;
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
                        Local rates(local[i]);
                        for(int j=0;j<9;j++)rates.apply(v[2*j],j);
                        prior.condition(response,v,float(.48+.52*strength[i]));
                        rivals.bySeat[i]=&response;
                        ++rivals.known;
                    }
                    known=rivals.known;
                    require(known>0);
                    study=version==3?
                        context::solve(model,rivals,s,path,frames,h,b,it,deadline,candidate,strength,&diag):
                        field::solve(model,rivals,s,path,frames,h,b,it,deadline,candidate);
                    require(study.attempted);
                    route=s.live.count()==2?"heads":"multi";
                }
            }else if(conf>0&&rules.preflop&&table::eligible(s,path,m)){
                // Shrink sparse or recently invalidated seats separately.
                for(int i=0;i<9;++i){
                    if(strength[i]>0&&s.live[i]&&s.actor!=i)++known;
                    for(auto& x:counts[i].xy)x*=std::sqrt(strength[i]);
                }
                auto x=table::context(s,path,anchor.view,m,counts,false);
                for(int off=1;off<9;off++){
                    Local rates(local[(s.actor+off)%9]);
                    for(int j=0;j<9;j++)rates.apply(x.seats[off-1][j],j);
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
                candidate.prob=table::Estimate(pre.eval(x)).mix(anchor.prob,m.ok,value);
                route="table";
            }
            bool limited=reference.limited||study.limited;
            if(limited)route="limited";
            const bool use=known&&!limited&&(route=="table"||study.accepted);
            if(!use)candidate.prob=anchor.prob;
            const fusion::Blend mix(m,anchor.prob,candidate.prob,anchor.scores,rules,use?conf:0);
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
                   {"worlds",diag.worlds},{"replies",diag.replies},{"reraises",diag.reraises},
                   {"penalty",diag.penalty},{"confidence",conf},{"weight",mix.weight},{"tv",mix.tv},{"tvBudget",mix.tvBudget},
                   {"cost",mix.regret},{"costBudget",mix.costBudget},{"protected",mix.capped},
                   {"considered",use},{"staticSamples",reference.samples},{"responseSamples",study.samples}}},
                {"refinement",{{"source","context"},{"bundle",std::to_string(model.digest)}}},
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
