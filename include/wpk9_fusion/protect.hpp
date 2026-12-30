#pragma once
// Local, measurable constraints on departures from a baseline policy.
// The score cap uses this model's utility units. It is not a bound on
// exploitability of a strategy in the underlying nine-player game.
#include "wpk9_field/search.hpp"

namespace wpk2::fusion {
using Strength=std::array<double,9>;
struct Limits {
    double anchor;   // minimum retained fraction of every baseline probability
    double movement; // maximum total variation when confidence is one
    double cost;     // proxy regret limit in units of the current menu scale
    bool preflop;
};
inline Limits limits(int v){
    switch(v){
        case 0:return {.18,.55,.035,true};
        case 1:return {.07,.82,.095,true};
        case 2:return {.10,.75,.075,false};
        default:throw std::invalid_argument("unknown mixture");
    }
}
struct Blend {
    double weight=0,tv=0,regret=0,tvBudget=0,costBudget=0;
    bool capped=false;
    Probs result{};
    Blend(const Menu& m,const Probs& reference,const Probs& candidate,
          const Probs& utility,Limits range,double trust){
        if(!(trust>=0&&trust<=1))throw std::invalid_argument("invalid trust");
        double loss=0,distance=0;
        for(int k=0;k<=fold;++k)if(m.ok[k]){
            double diff=double(reference[k])-candidate[k];
            loss+=diff*utility[k];distance+=.5*std::abs(diff);
        }
        // Facing a large call reduces both budgets. A discrepancy cannot
        // consume extra budget simply because several opponents are known.
        const double risk=1./(1.+.75*m.call/std::max(1,m.pot));
        tvBudget=range.movement*risk*trust;
        costBudget=range.cost*risk*trust;
        weight=(1.-range.anchor)*trust;
        double ceiling=weight;
        if(distance>0)weight=std::min(weight,tvBudget/distance);
        if(loss>0)weight=std::min(weight,costBudget/loss);
        capped=weight+1e-10<ceiling;
        for(int k=0;k<=fold;++k)if(m.ok[k]){
            result[k]=float(std::lerp(double(reference[k]),double(candidate[k]),weight));
            const double delta=double(reference[k])-result[k];
            tv+=.5*std::abs(delta);
            regret+=delta*utility[k];
            if(result[k]+1e-6<range.anchor*reference[k])throw std::logic_error("anchor lost");
        }
        if(!(tv<=tvBudget+1.e-6&&regret<=costBudget+1.e-5))
            throw std::logic_error("excessive deviation");
    }
};

inline double confidence(const Betting& s,const Path& path,const Strength& trust){
    int n=0;
    double total=0,high=0;
    for(int i=0;i<9;++i)if(s.live[i]&&s.actor!=i){
        ++n;
        total+=trust[i];
        high=std::max(high,trust[i]);
    }
    if(!n)return 0;
    const int last=path.st[s.street].last;
    const auto average=total/n;
    const double raiser=last>=0&&last<9&&s.live[last]&&s.actor!=last?trust[last]:average;
    return std::clamp(.5*average+.3*raiser+.2*high,0.,1.);
}
} // namespace wpk2::fusion
