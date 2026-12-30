#pragma once
#include "wpk9_precision/equity.hpp"
#include "wpk9_v2/resolve.hpp"

// The new path is restricted to heads-up calls that end all betting. No
// opponent card is an argument. Evaluate all compatible hands under the
// same public-history likelihood as the frozen engine.
namespace wpk2::equity {
struct Integration {
    std::array<double,3> probability{}; // loss, split, win
    uint64_t boards_evaluated=0;
    int holdings=0;
};
inline std::array<uint32_t,3> flop_outcomes(Hand h,Hand v,const Board& b) {
    auto unavailable=look::mask(h)|look::mask(v);
    for(int x:b)unavailable|=1ull<<x;
    require(b.size()==3&&std::popcount(unavailable)==7,"bad showdown cards");
    Board run=b;
    run.resize(5);
    std::array<uint32_t,3> counts{};
    for(int i=0;i<51;++i)if(!(unavailable&(1ull<<i))){
        run[3]=i;
        for(int j=i+1;j<52;++j)if(!(unavailable&(1ull<<j))){
            run[4]=j;
            int a=hu::rank7(h,run),d=hu::rank7(v,run);
            ++counts[1+(a>d)-(a<d)];
        }
    }
    return counts;
}
inline bool integrate(const Table& table, Hand us, const Board& b, const look::Range& range,
                      look::Deadline limit, Integration& calc) {
    require(b.empty()||b.size()==3,"need preflop or flop");
    const uint32_t denom=b.empty()?boards:990;
    Integration complete;
    for(const auto& pair:range.combos){
        if((complete.holdings&15)==0&&limit.expired())return false;
        std::array<uint32_t,3> tally{};
        if(b.empty()){
            auto c=table.get(us,pair.hand);
            tally={c.lost(),c.tie,c.win};
        }else tally=flop_outcomes(us,pair.hand,b);
        require(tally[0]+tally[1]+tally[2]==denom,"wrong conditional deck size");
        for(int k=0;k<3;++k)complete.probability[k]+=pair.weight*tally[k]/denom;
        complete.boards_evaluated+=denom;
        ++complete.holdings;
    }
    const auto& p=complete.probability;
    require(std::abs(p[0]+p[1]+p[2]-1)<1e-6&&complete.holdings==(b.empty()?1225:1081),
            "incomplete range integration");
    if(limit.expired())return false;
    calc=complete;
    return true;
}
inline look::Study search(const Table& table,const look::Bundle& model,const Betting& s,
              const Path& path,const look::History& history,Hand h,const Board& b,int panel,
              int max_samples,look::Deadline timer,Advice& a,Integration& calc) {
    const auto& m=a.menu;
    if(s.live.count()!=2||s.street>1||!m.closing||s.can_raise()||!m.ok[fold]||m.dominated||
       !model.opt.closing)
        return look::polish(model,s,path,history,h,b,panel,max_samples,timer,a);
    look::Study r;
    r.attempted=true;
    auto other=s.live;
    other.reset(s.actor);
    int rival=int(std::countr_zero(other.to_ulong()));
    look::Range range;
    if(!range.infer(rival,model,look::Deck(h,b),history,look::public_prefixes(b),panel,timer)||
       !integrate(table,h,b,range,timer,calc)){
        r.limited=true;
        return r;
    }
    Betting end=s;
    end.act(s.actor,m.move[0]);
    const auto pay=look::outcomes(s,end,rival,panel);
    double ev=0,risk=0;
    for(int i=0;i<3;++i){
        ev+=pay[i]*calc.probability[i];
        risk+=std::max(0.,-pay[i])*calc.probability[i];
    }
    r.accepted=true;
    r.enumerated=true;
    r.samples=calc.holdings;
    r.fraction=model.opt.closing;
    r.mean[0]=ev/m.scale;
    r.loss[0]=risk/m.scale;
    r.effective.push_back(range.effective);
    r.field.push_back(range.field);
    const int original=look::argmax(m,a.scores);
    a.scores[0]=std::lerp(a.scores[0],r.mean[0]-model.opt.risk*r.loss[0],r.fraction);
    a.prob=distribution(m,a.scores,model.opt.temperature);
    r.changed=look::argmax(m,a.scores)!=original;
    return r;
}
} // namespace wpk2::equity
