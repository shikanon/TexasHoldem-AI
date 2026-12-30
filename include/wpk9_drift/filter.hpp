#pragma once
// Inference over an anonymous seat's current run length. Each input
// contains the same 12 opportunity/hit pairs as the existing history model.
// An observation is one completed hand. No cards or results are accepted.
#include "wpk9_history/style.hpp"
#include <numeric>

namespace wpk2::drift {
using history::Counter;
constexpr int limit=96;
constexpr double hazard=.012;
inline void require(bool q){if(!q)throw std::invalid_argument("invalid observation");}

struct Observation {
    // Mutually exclusive within each row. Preflop first decision, free
    // postflop, facing postflop and conditional size of a postflop raise.
    std::array<std::array<double,3>,4> x{};
    Observation()=default;
    explicit Observation(const Counter& h){
        h.features();
        const auto& z=h.xy;
        x[0]={z[0]-z[1],z[1]-z[3],z[3]};
        x[1]={z[12]-z[13],z[13],0};
        x[2]={z[15],z[14]-z[15]-z[17],z[17]};
        x[3]={z[18]-z[19]-z[21],z[19],z[21]};
        require(z[0]<=1&&z[0]==z[2]&&z[14]==z[16]&&z[18]==z[20]);
        for(const auto& row:x)for(double a:row)require(a>=0&&a<=128&&std::floor(a)==a);
    }
    void add(const Observation& d){
        for(int g=0;g<4;++g)for(int k=0;k<3;++k)x[g][k]+=d.x[g][k];
    }
    double predict(const Observation& obs)const{
        // Prior means derived from the original feature centering. This
        // factorized likelihood is a working model of public observations.
        constexpr double prior[4][3]={{4.55,.98,1.47},{2.70,1.80,0.},
                                      {1.8,2.6,.6},{1.36,1.08,1.56}};
        double p=1.;
        for(int g=0;g<4;++g){
            const auto& d=obs.x[g];
            if(!(d[0]+d[1]+d[2]))continue;
            const auto& r=x[g];
            double total=prior[g][0]+prior[g][1]+prior[g][2]+r[0]+r[1]+r[2];
            for(int a=0;a<3;++a){
                for(int j=0;j<int(d[a]);++j){
                    p*=(prior[g][a]+r[a]+j)/total;
                    total+=1.;
                }
            }
        }
        return std::max(p,1.e-250);
    }
};
struct Filter {
    std::array<Observation,limit> actions{};
    std::array<Counter,limit> records{};
    // age[j] has support j+1 hands. The final bin includes longer runs.
    std::array<double,limit> age{};
    int hands=0;
    Counter stable{},fast{},adaptive{};
    void commit(const Counter& h){
        const Observation e(h);
        const int valid=std::min(hands,limit);
        Observation prior;
        std::array<double,limit> a{};
        a[0]=(hands?hazard:1.)*prior.predict(e);
        for(int j=0;j<valid;++j){
            const int i=(hands-1-j)%limit;
            prior.add(actions[i]);
            a[std::min(j+1,limit-1)]+=(1.-hazard)*age[j]*prior.predict(e);
        }
        const double norm=std::accumulate(a.begin(),a.end(),0.);
        require(norm>0&&std::isfinite(norm));
        for(int j=0;j<limit;++j)age[j]=a[j]/norm;
        records[hands%limit]=h;
        actions[hands%limit]=e;
        ++hands;
        stable.commit(h);
        for(size_t j=0;j<fast.xy.size();++j)fast.xy[j]=.90*fast.xy[j]+h.xy[j];
        // A record receives its usual weight times the posterior mass of
        // runs long enough to include it. A small fixed floor avoids an
        // abrupt collapse under an isolated extreme action.
        Counter short_term{};
        double decay=1.,survival=1.;
        for(int j=0;j<std::min(hands,limit);++j){
            const double weight=decay*std::clamp(survival,0.,1.);
            const auto& z=records[(hands-j-1)%limit];
            for(size_t k=0;k<z.xy.size();++k)short_term.xy[k]+=weight*z.xy[k];
            survival-=age[j];
            decay*=.976;
        }
        for(size_t k=0;k<stable.xy.size();++k)
            adaptive.xy[k]=.18*stable.xy[k]+.82*short_term.xy[k];
        adaptive.features();
    }
};
} // namespace wpk2::drift
