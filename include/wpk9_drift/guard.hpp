#pragma once
#include "wpk9_drift/filter.hpp"

namespace wpk2::drift {
// Leave the existing exponential history untouched unless the posterior
// supports a short run at two consecutive settlements. Keep a fraction of
// earlier evidence after a reset, then resume the original update rule.
struct Guard {
    static constexpr int recent=24, warm=40;
    static constexpr double high=.70, retain=.08;
    Filter sequence{};
    Counter counts{};
    int previous=0,resets=0;
    bool last=false;
    bool commit(const Counter& action){
        sequence.commit(action);
        counts.commit(action);
        const auto& f=sequence;
        const auto p=std::accumulate(f.age.begin(),f.age.begin()+recent,0.);
        bool eligible=f.hands-previous>=warm&&p>=high;
        if(eligible&&last){
            double cumulative=0;
            int span=0;
            while(span<recent&&cumulative<p*.5)cumulative+=f.age[span++];
            require(span>0&&span<=recent&&span<=f.hands);
            Counter after{};
            for(int j=span;j>0;--j)after.commit(f.records[(f.hands-j)%limit]);
            for(size_t k=0;k<counts.xy.size();++k)
                counts.xy[k]=retain*counts.xy[k]+(1.-retain)*after.xy[k];
            counts.features();
            previous=f.hands;
            ++resets;
            last=false;
            return true;
        }
        last=eligible;
        return false;
    }
};
} // namespace wpk2::drift
