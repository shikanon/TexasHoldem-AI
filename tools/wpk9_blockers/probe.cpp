// Offline scoring only. This endpoint does not accept the target's hole
// cards or future community cards. The evaluator joins labels in Node.
#include "wpk9_blockers/cavity.hpp"
#include "wpk9_field/public.hpp"

namespace {
using namespace wpk2;
using namespace wpk2::look;
using namespace wpk2::field;
using namespace wpk2::blockers;

struct Evaluator {
    Bundle base;
    history::Conditioning offset;
    explicit Evaluator(const char* file,const char* layer):base(file),offset(layer){}
    Json operator()(const Json& q)const{
        static const std::set<std::string> allowed{"op","profile","mode","rounding","allocation","sb","bb",
            "button","stack","seat","hole","board","actions","budget_ms","iterations","seed","counts","request_id"};
        field::require(q.at("op")=="posterior"&&q.size()==allowed.size());
        const int id=field::integer(q.at("request_id"));
        for(auto it=q.begin();it!=q.end();++it)field::require(allowed.contains(it.key()));
        const auto& counts=q.at("counts");
        Records rec{};
        field::require(counts.is_array()&&counts.size()==9);
        for(int seat=0;seat<9;++seat){
            field::require(counts[seat].is_array()&&counts[seat].size()==24);
            rec[seat].xy=counts[seat].get<decltype(rec[seat].xy)>();
            rec[seat].features();
        }
        return public_view(q,[&](const Betting& s,const Path& path,const History& frames,
            Hand h,const Board& b,int,int,int,Clock::time_point started)->Json{
            field::require(s.live.count()<=6&&s.live.count()>=2);
            const Advice a(base.value,s,path,h,b,0);
            field::require(strength(base.opt,s,path,a)>0);
            int focus=-1;
            for(auto it=frames.rbegin();it!=frames.rend();++it){
                const int i=it->state.actor;
                if(i!=s.actor&&s.live[i]&&it->move.kind!=Kind::Check&&rec[i].xy[0]>=7){
                    focus=i;break;
                }
            }
            if(focus<0)return {{"request_id",id},{"skip",true}};
            const Deck deck(h,b);
            const auto visible=public_prefixes(b);
            std::array<Range,9> all;
            std::vector<const Range*> group{&all[focus]};
            for(int i=0;i<9;++i)if(i!=s.actor){
                auto model=base;
                if(rec[i].xy[0]>=7)offset.condition(model,rec[i].features(),850*.001f);
                field::require(all[i].infer(i,model,deck,frames,visible,0,{Clock::time_point::max()}));
                if(i!=focus&&s.live[i])group.push_back(&all[i]);
            }
            const auto& combos=all[focus].combos;
            const auto live=solve(group,deck.occupied);
            for(int i=0;i<9;++i)if(!s.live[i])group.push_back(&all[i]);
            field::require(group.size()==8);
            const auto full=solve(group,deck.occupied);
            const auto ms=std::chrono::duration<double,std::milli>(Clock::now()-started).count();
            std::vector<int> index;
            Mass raw;
            for(auto& c:combos){
                auto [x,y]=c.hand;
                if(x>y)std::swap(x,y);
                index.push_back(52*x+y);
                raw.push_back(c.weight);
            }
            return {{"request_id",id},{"focus",focus},{"street",s.street},{"active",s.live.count()-1},{"index",index},
                {"raw",raw},{"live",live.focus},{"full",full.focus},{"nextLive",live.next},
                {"nextFull",full.next},{"residual",std::max(live.residual,full.residual)},
                {"clipped",live.clipped+full.clipped},{"ms",ms}};
        });
    }
};
}
int main()try{
    const auto* file=std::getenv("WPK9_PREFLOP_FILE");
    const auto* layer=std::getenv("WPK9_HISTORY_FILE");
    if(!file||!layer)throw std::runtime_error("missing model or weights");
    const Evaluator audit(file,layer);
    return wpk2::field::serve(audit);
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
