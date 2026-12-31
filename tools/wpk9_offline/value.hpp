#pragma once
#include "wpk9_table/network.hpp"
#include "wpk9_v2/resolve.hpp"

namespace wpk2::offline {
// Within-decision estimates, in the model's menu units. The reference
// and candidate must be priced with the SAME conditional action values.
struct Value {
    double edge=0,spread=0,down=0;
    // Extra downside, larger calls and extra live opponents can only
    // reduce support. No independent-network or normality assumption.
    double scale(int pot,int call,int opponents,double lossPrice)const{
        const double exposed=double(pot)/(pot+120.);
        const double load=1.+double(call)/(call+120.)+exposed*(1.-1./opponents);
        const double gain=std::max(0.,edge-load*lossPrice*std::max(0.,down));
        return gain/std::hypot(gain,load*spread+std::numeric_limits<float>::epsilon());
    }
};

inline Value tableValue(const table::Predictions& y,const Probs& ref,const Probs& candidate){
    // Pair each network's two policy values BEFORE measuring disagreement.
    // Matches table::Estimate's direct/relative heads. Fold is worth zero.
    Value v;
    std::array<double,3> change{};
    for(int j=0;j<3;++j){
        const auto& z=y[j];
        for(int k=0;k<actions;++k){
            const double d=double(candidate[k])-ref[k];
            const double value=k?.45f*z[k]+.55f*(z[0]+z[5+k]):z[k];
            change[j]+=d*value;
            v.down+=d*std::max(0.f,z[10+k])/3;
        }
        v.edge+=change[j]/3;
    }
    for(double d:change)v.spread+=(d-v.edge)*(d-v.edge)/2;
    v.spread=std::sqrt(v.spread);
    return v;
}

inline Value searchValue(const look::Study& study,const Probs& ref,const Probs& candidate){
    // Every action's error is measured against one common mode on
    // paired runouts. By the triangle inequality this bounds the sample
    // standard error of the weighted difference, without independence.
    // Enumeration has zero sampling error. Range errors remain possible.
    Value v;
    for(int k=0;k<=fold;++k){
        const double d=double(candidate[k])-ref[k];
        v.edge+=d*study.mean[k];
        v.down+=d*study.loss[k];
        v.spread+=std::abs(d)*study.error[k];
    }
    return v;
}
} // namespace wpk2::offline
