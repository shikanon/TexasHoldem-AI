// Additional local research solver. Takes only the current seat's view
// and public frequencies. Reconstructs its own first river decision to
// maintain one consistent plan after a check, bet or observed raise.
#include "wpk9_balance/plan.hpp"
#include "wpk9_field/public.hpp"
#include <cstdlib>
namespace {
using namespace wpk2;
using namespace wpk2::balance;
using field::integer;
using hu::Json;
std::string env(const char* key){
    const char* v=std::getenv(key);
    ensure(v&&*v);
    return v;
}
struct Player{
    Bundle model{env("WPK9_PREFLOP_FILE")};
    history::Conditioning layer{env("WPK9_HISTORY_FILE")};
    Json operator()(const Json& q)const{
        ensure(q.size()==21&&q.at("op")=="balance");
        auto id=integer(q.at("request_id"));
        return field::public_view(q,[&](const Betting& s,const Path& p,const History& hist,
            Hand h,const Board& b,int it,int /*seed*/,int ms,Clock::time_point start)->Json{
            ensure(s.street==3&&s.live.count()==2);
            const auto mode=integer(q.at("policy"));
            const int done=integer(q.at("completed"));
            const auto& trust=q.at("trust");
            const auto& counts=q.at("counts");
            ensure(mode<=1&&trust.is_array()&&trust.size()==9&&counts.is_array()&&counts.size()==9);
            int other=-1;
            history::Style evidence{};
            for(int i=0;i<9;++i){
                history::Counter counter;
                ensure(counts[i].is_array()&&counts[i].size()==counter.xy.size());
                for(size_t k=0;k<counter.xy.size();++k){
                    ensure(counts[i][k].is_number());
                    counter.xy[k]=counts[i][k].get<double>();
                    if(i==s.actor||!done)ensure(counter.xy[k]==0);
                }
                auto features=counter.features();
                ensure(trust[i].is_number());
                double t=trust[i].get<double>();
                ensure(t>=0&&t<=1&&counter.xy[0]<=done+1e-6&&
                   (!t||(i!=s.actor&&done>=10&&counter.xy[0]>0)));
                if(i!=s.actor&&s.live[i]){other=i;evidence=features;}
            }
            ensure(other>=0);
            double t=mode==1?trust[other].get<double>():0.;
            auto skip=[&](const char* reason){return Json{{"request_id",id},{"skip",reason}};};
            auto at=std::find_if(hist.begin(),hist.end(),[&](const Frame& f){
                return f.state.street==3&&f.state.actor==s.actor&&f.state.live.count()==2;
            });
            if(it<anchor_steps+response_steps)return skip("iterations");
            if(at==hist.end()&&!s.can_raise())return skip("closed");
            const Deadline clock{start+std::chrono::milliseconds(ms)};
            try{
                auto& root=at==hist.end()?s:at->state;
                auto& path=at==hist.end()?p:at->path;
                const size_t offset=at-hist.begin();
                std::unique_ptr<Bundle> adapted;
                if(t>0){
                    adapted=std::make_unique<Bundle>(model);
                    layer.condition(*adapted,evidence,float(.48+.52*t));
                }
                Plan plan(model,adapted.get(),t,root,path,History(hist.begin(),at),b,clock);
                const auto& game=plan.final_plan();
                const auto* selected=game.tree->branch(hist,offset);
                if(!selected||selected->role)return skip("off_tree");
                auto* safe=plan.safe.tree->branch(hist,offset);
                auto* target=plan.reply?plan.reply->tree->branch(hist,offset):safe;
                ensure(safe&&target);
                const auto& a=plan.result;
                // The first access to the player's actual private cards in
                // the strategy computation comes after both public solves.
                const int k=plan.base.index(h);
                const double w=plan.posterior(hist,offset,k);
                Json moves=Json::array(),prob=Json::array(),base=Json::array(),response=Json::array();
                const Menu menu(s,p,0);
                double total=0;
                for(size_t j=0;j<selected->edges.size();++j){
                    const auto& edge=selected->edges[j];
                    const double z=edge.policy[k],x=safe->edges[j].policy[k],y=target->edges[j].policy[k];
                    ensure(std::abs(z-std::lerp(x,y,w))<1.e-8);
                    if(!menu.ok[edge.key]||(edge.key==fold&&selected->no_fold[k])){
                        ensure(z==0);
                        continue;
                    }
                    moves.push_back(hu::token(edge.move));
                    prob.push_back(z);base.push_back(x);response.push_back(y);
                    total+=z;
                }
                ensure(std::abs(total-1.)<1.e-8);
                within(clock);
                return {{"request_id",id},{"seat",s.actor},{"actions",moves},{"prob",prob},
                    {"anchor",base},{"target",response},{"rival",other},{"priorActions",hist.size()-offset},
                    {"pot",root.pot},{"steps",a.steps},{"trust",t},{"weight",a.weight},{"posterior",w},
                    {"proposed",a.proposed},{"tests",a.tests},{"budget",a.budget},
                    {"lower",a.baseline},{"upper",a.upper},{"worst",a.worst},{"model",a.ordinary},
                    {"modelAnchor",a.baseline_fit},{"nodes",game.nodes},{"hands",size}};
            }catch(const Timeout&){return skip("timeout");}
        });
    }
};
}
int main()try{
    Player player;
    return field::serve([&](const Json& q){return player(q);});
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}

