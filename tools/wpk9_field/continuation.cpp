// The teacher searches a public action menu at the root. Simulated future
// hero turns use the distilled policy only where a recursive solve would
// otherwise occur. The alternate build directly tests that cheap policy.
#include "wpk9_field/public.hpp"
#include <cstdlib>
#include <filesystem>

namespace {
using namespace wpk2;
using field::Json;
using field::require;
#ifdef WPK2_FAST
constexpr bool fast=true;
#else
constexpr bool fast=false;
#endif
Json decide(const look::Bundle& base,const Model& student,const Json& q){
    require(q.is_object()&&q.size()==16+q.count("continuation")+q.count("request_id")&&
        q.at("op")=="decide"&&q.value("continuation","blueprint")=="blueprint");
    return field::public_view(q,[&](const Betting& s,const Path& p,const look::History& history,
             Hand h,const Board& board,int limit,int seed,int ms,look::Clock::time_point started){
        Advice r(base.value,s,p,h,board,0);
        const double rnd=seed*0x1p-31;
        int prior=choose(r.prob,rnd);
        field::Continuation later{student};
        look::Study a;
        if constexpr(fast)later.apply(base.opt,s,p,r);
        else{
            const field::Table table(base);
            a=field::solve(base,table,s,p,history,h,board,limit,
                          {started+std::chrono::milliseconds(ms)},r,&later);
        }
        int pick=choose(r.prob,rnd);
        Json moves=Json::array(),prob=Json::array();
        for(int k=0;k<=fold;++k)if(r.menu.ok[k]){
            moves.push_back(hu::token(r.menu.move[k]));
            prob.push_back(r.prob[k]);
        }
        const auto elapsed=std::chrono::duration<double,std::milli>(look::Clock::now()-started).count();
        Json res={{"actor",s.actor},{"pot",s.pot},{"call",s.call()},{"panel",0},
            {"actions",moves},{"action",hu::token(r.menu.move[pick])},{"prob",prob},
            {"iterations",a.samples},{"limited",a.limited},{"elapsed_ms",elapsed},
            {"method",a.accepted?"wpk2_resolve":"wpk2_net"},{"insurance","excluded"},
            {"refinement",{{"source",fast?"wpk2_gated":"wpk2_future"},{"bundle",std::to_string(base.digest)},
                           {"student",std::to_string(student.digest)}}},
            {"proxy",{{"visits",later.reached},{"changes",later.changed}}},
            {"experiment",{{"searched",a.attempted},{"adopted",a.accepted},{"changed",prior!=pick},
               {"trigger",later.reached?(fast?"proxy":"future"):
                   !a.attempted?"skip":a.enumerated?"terminal":s.street?"postflop":"preflop"}}}};
        if(a.attempted)res["search"]={{"enumeration",a.enumerated},{"trials",a.trials},
            {"effective_combos",a.effective},{"field_mass",a.field}};
        if(s.can_raise())res["raise_to"]={s.min_to(),s.max_to()};
        if(q.contains("request_id"))res["request_id"]=field::integer(q.at("request_id"));
        return res;
    });
}
}
int main(int argc,char** argv)try{
    const char* path=argc==2?argv[1]:std::getenv("WPK9_PREFLOP_FILE");
    require(argc<=2&&path&&*path);
    const look::Bundle base(path);
    const auto root=std::filesystem::path(path).parent_path().parent_path();
    const Model student((root/"sparring"/"student.wpk").string());
    require(!student.calibrated&&student.nets.size()==1&&student.digest==7916763606891340097ull);
    return field::serve([&](const auto& q){return decide(base,student,q);});
}catch(const std::exception& e){std::cerr<<e.what()<<std::endl;return 1;}
