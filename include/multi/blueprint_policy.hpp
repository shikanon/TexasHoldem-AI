#pragma once
#include "multi/blueprint.hpp"
#include "multi/blueprint_weights.hpp"

namespace multi::bp {
struct Policy {
    Choice choice;
    Dist prob;
    int visits=0;
};
inline Policy lookup(const Betting& s,Path h,double strength,Fees f,int panel) {
    auto d=options(s,h,strength,f);
    if (panel<0 || panel>=6) return {d,d.prior};
    const auto word=learned[panel][d.key];
    const int count=word>>24;
    Dist avg{};
    double last=0;
    for (int j=0;j<3;++j) {
        double cdf=double((word>>(16-8*j))&255)/255.;
        avg[j]=cdf-last; last=cdf;
    }
    avg[3]=1-last;
    // At the training depth limit only conditional fold/call was learned.
    // Keep legal re-raises at their prior mass outside that tree.
    if (h.raises>=(s.street ? 1 : 2)) {
        const double passive=d.prior[0]+d.prior[1], z=avg[0]+avg[1];
        if (!z || !d.prior[1]) return {d,d.prior,0};
        avg={avg[0]*passive/z,avg[1]*passive/z,d.prior[2],d.prior[3]};
    }
    // Small compressed buckets are regularizers, never exact nine-seat
    // solves. A cold or incompatible context retains its full prior.
    return {d,blend(d,avg,.80*count/(count+24.)),count};
}
} // namespace multi::bp
