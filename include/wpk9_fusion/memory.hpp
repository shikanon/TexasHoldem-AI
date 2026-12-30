#pragma once
// Anonymous, prequential mixture. Each component predicts the next public
// event before it sees it. The long component is capped on input to the
// network, whose training history used a 0.976 decay.
#include "wpk9_drift/guard.hpp"

namespace wpk2::fusion {
using history::Counter;
using drift::Observation;

struct Trace {
    double decay;
    Counter total{};
    Observation evidence{};
    void update(const Counter& h,const Observation& event){
        for(auto& g:evidence.x)for(auto& a:g)a*=decay;
        evidence.add(event);
        for(size_t i=0;i<h.xy.size();++i)total.xy[i]=total.xy[i]*decay+h.xy[i];
    }
    void correct(const Trace& recent){
        auto keep=[](double a,double b){
            return b+drift::Guard::retain*(a-b);
        };
        for(int i=0;i<4;++i)for(int j=0;j<3;++j)
            evidence.x[i][j]=keep(evidence.x[i][j],recent.evidence.x[i][j]);
        for(size_t k=0;k<total.xy.size();++k)
            total.xy[k]=keep(total.xy[k],recent.total.xy[k]);
    }
};
struct Memory {
    static constexpr int minHands=10;
    using Values=std::array<double,3>;
    std::array<Trace,3> traces{{{.998},{.976},{.90}}};
    Values score{};
    drift::Guard guard{};
    double gain=0; // discounted log score vs the feature-centering prior
    double change=0;
    double last=0;
    int restarts=0;
    int age()const{return guard.sequence.hands-guard.previous;}
    Values weights()const{
        const double m=*std::max_element(score.begin(),score.end());
        Values u{};
        double total=0;
        for(size_t j=0;j<u.size();++j)total+=(u[j]=std::exp(.55*(score[j]-m)));
        for(auto& v:u)v=.93*v/total+.07/3;
        return u;
    }
    double trust()const{
        // Predictability and sample size both matter. A weak but stable
        // bias needs more time. Reset the warm-up on a confirmed change.
        const double n=std::min(traces[0].total.xy[0],double(age()));
        if(age()<minHands||n<7)return 0;
        const double skill=-std::expm1(-std::max(0.,gain)/3.);
        const double mature=-std::expm1(-(n-6.)/14.);
        const double discount=guard.last?.35:1.;
        return discount*mature*(.32+.68*skill);
    }
    Counter profile()const{
        Counter c;
        auto mix=weights();
        for(size_t j=0;j<traces.size();++j){
            const auto& z=traces[j].total.xy;
            const double k=mix[j]*std::min(1.,41./std::max(1.,z[0]));
            for(size_t i=0;i<z.size();++i)c.xy[i]+=k*z[i];
        }
        c.features();
        return c;
    }
    bool commit(const Counter& h){
        const Observation o(h);
        const auto mix=weights();
        const double ref=Observation{}.predict(o);
        double pred=0;
        for(size_t j=0;j<traces.size();++j){
            auto& t=traces[j];
            const auto p=t.evidence.predict(o);
            pred+=mix[j]*p;
            score[j]=.973*score[j]+std::clamp(std::log(p/ref),-4.,4.);
            t.update(h,o);
        }
        last=std::log(pred/ref);
        gain=.986*gain+std::clamp(last,-3.,3.);
        const bool reset=guard.commit(h);
        const auto& f=guard.sequence;
        change=std::accumulate(f.age.begin(),f.age.begin()+drift::Guard::recent,0.);
        if(reset){
            // Reconstruct the short suffix from the same posterior used
            // by the detector. Retain only 8% of older counts.
            int span=0;
            double p=0;
            while(span<drift::Guard::recent&&p<change*.5)p+=f.age[span++];
            drift::require(span>0&&span<=f.hands);
            for(auto& t:traces){
                Trace recent{t.decay};
                for(int j=span;j>0;--j){
                    const auto& past=f.records[(f.hands-j)%drift::limit];
                    recent.update(past,Observation(past));
                }
                t.correct(recent);
            }
            gain=0;
            score.fill(0);
            ++restarts;
        }
        return reset;
    }
};
} // namespace wpk2::fusion
