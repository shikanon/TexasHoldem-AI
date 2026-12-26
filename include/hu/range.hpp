#pragma once
#include "hu/policy.hpp"
#include <algorithm>
#include <numeric>

namespace hu {
inline void normalize(Range& r,const Board& board) {
    double sum=0;
    for (int i=0; i<1326; ++i) {
        if (blocked(hand_of(i),board)) r[i]=0;
        if (!std::isfinite(r[i]) || r[i]<0) throw std::invalid_argument("invalid reach");
        sum+=r[i];
    }
    if (!(sum>0 && std::isfinite(sum))) throw std::invalid_argument("zero reach");
    for (double& p:r) p/=sum;
}

// A public action outside the network's menu is evidence, not a command
// to change pot geometry. Interpolation is a diagnostic approximation.
inline double likelihood(const Dist& d,Action a,bool& approximate) {
    const Choice *lo=nullptr,*hi=nullptr;
    for (const auto& c:d) {
        if (c.action==a) return c.prob;
        if (c.action.kind!=Kind::Raise) continue;
        const int n=c.action.to;
        if (n<a.to && (!lo || n>lo->action.to)) lo=&c;
        if (n>a.to && (!hi || n<hi->action.to)) hi=&c;
    }
    if (a.kind!=Kind::Raise || (!lo&&!hi))
        throw std::invalid_argument("unsupported historical action");
    approximate=true;
    if (!lo || !hi) return (lo?lo:hi)->prob;
    return std::lerp(lo->prob,hi->prob,double(a.to-lo->action.to)/(hi->action.to-lo->action.to));
}
inline bool condition(Range& r,const State& s,const PolicyTable& policy,Action a) {
    if (policy.size()!=1326 || !s.legal(a)) throw std::invalid_argument("invalid range update");
    bool approx=false;
    for (int i=0; i<1326; ++i) {
        if (blocked(hand_of(i),s.board)) r[i]=0;
        else r[i]*=likelihood(policy[i],a,approx);
    }
    normalize(r,s.board);
    return approx;
}
}
