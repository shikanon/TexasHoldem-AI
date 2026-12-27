#pragma once
#include "hu/range.hpp"
#include "hu/solver.hpp"
#include <algorithm>
#include <vector>
#include <stdexcept>

namespace hu {
struct OpeningGuard {
    double mix=0, bound_pct=0, stress_pct=0;
};
// Only the response to an opening river jam changes. The caller must
// supply one unextended plan evaluated with these exact public ranges.
// Add bound_pct to its original root gap. stress_pct bounds the increase,
// not the original gap, under 1% contamination of the attacking hand prior
// AFTER compatibility conditioning. Both quantities are percentage points.
inline OpeningGuard guard_opening(const State& root,const Ranges& ranges,
                                  const PolicyTable& network,RiverPlan& plan) {
    root.validate();
    const auto& original=plan.root;
    if ((root.initial!=10000 && root.initial!=20000) || root.street!=3 || root.terminal ||
        (!root.history.empty() && root.history.back().street==3) ||
        root!=plan.origin || network.size()!=1326 || original.status!="ok" ||
        !(original.error_pct>=0 && original.error_pct<=.3) ||
        !(original.compatible_mass>=1e-6 && original.compatible_mass<=1+1e-9))
        throw std::invalid_argument("invalid pre-jam plan");
    const Action jam{Kind::Raise,root.max_to()};
    auto& response=plan.tables.at({jam.to});
    if (response.size()!=1326 || !root.legal(jam))
        throw std::invalid_argument("missing river jam response");
    Ranges weights=ranges;
    for (auto& r:weights) normalize(r,root.board);
    const auto& v=weights[root.actor];
    const auto& w=weights[1-root.actor];
    const auto& cap=original.br_cfv[root.actor];
    const double stake=root.pot()/2.;
    struct Hole { int id,rank; unsigned long long mask; };
    std::vector<Hole> live;
    Range old{},target{},predicted{},mass{},slack{},slope{};
    for(int i=0;i<1326;++i) {
        const auto h=hand_of(i);
        if (blocked(h,root.board)) continue;
        const auto& row=network[i];
        if (row.empty() || row.size()>32)
            throw std::invalid_argument("invalid river model menu");
        double sum=0;
        for (std::size_t k=0;k<row.size();++k) {
            const auto& [a,p]=row[k];
            if (!root.legal(a) || !std::isfinite(p) || p<0 || p>1+1e-12)
                throw std::invalid_argument("invalid river model probability");
            for (std::size_t t=0;t<k;++t) if (a==row[t].action)
                throw std::invalid_argument("duplicate river model action");
            sum+=p;
        }
        if (std::abs(sum-1.)>1e-9)
            throw std::invalid_argument("incomplete river model probabilities");
        const auto& r=response[i];
        if (r.size()!=2 || r[0].action!=Action{Kind::Fold} || r[1].action!=Action{Kind::Call} ||
            !(r[0].prob>=0 && r[0].prob<=1 && r[1].prob>=0 && r[1].prob<=1 && std::abs(r[1].prob+r[0].prob-1.)<1e-9) ||
            !std::isfinite(cap[i]))
            throw std::invalid_argument("invalid public jam probability or cap");
        live.push_back({i,rank7(h,root.board),(1ULL<<h[0])|(1ULL<<h[1])});
        target[i]=old[i]=r[1].prob;
        predicted[i]=prob(row,jam)*v[i];
    }
    // Conditional best response under the observed action likelihood. No
    // assigned choice on zero reach, zero predicted support or numerical tie.
    bool moved=false;
    for (const auto& i:live) {
        if (!w[i.id]) continue;
        double g=0,z=0;
        for (const auto& j:live) if (!(i.mask&j.mask)) {
            const double gain=stake+root.initial*((i.rank>j.rank)-(i.rank<j.rank));
            g+=predicted[j.id]*gain;
            z+=predicted[j.id];
        }
        if (std::abs(g)>1e-8*z) target[i.id]=g>0;
        moved|=target[i.id]!=old[i.id];
    }
    if (!moved) return {};
    // For each attacking hand j, the jam CFV is affine along the mix.
    // max(0, J_j(t) - BR_j(0)) upper-bounds any BR increase, because
    // all alternatives to the jam remain unchanged.
    double total=0;
    for (const auto& j:live) {
        double j0=0,grad=0,m=0;
        for (const auto& i:live) if (!(j.mask&i.mask)) {
            const int k=i.id;
            const double coefficient=root.initial*((j.rank>i.rank)-(j.rank<i.rank))-stake;
            j0+=w[k]*(stake+old[k]*coefficient);
            grad+=w[k]*(target[k]-old[k])*coefficient;
            m+=w[k];
        }
        if (j0>cap[j.id]+1e-6 || std::abs(cap[j.id])>root.initial*m+1e-6) throw std::runtime_error("inconsistent branch or solver BR");
        mass[j.id]=m;
        slope[j.id]=grad;
        slack[j.id]=std::max(0.,cap[j.id]-j0);
        total+=v[j.id]*m;
    }
    if (std::abs(total-original.compatible_mass)>1e-9)
        throw std::runtime_error("inconsistent pre-jam compatibility");
    const double scale=50./root.pot();
    const double budget=std::min(.10,.30-original.error_pct);
    auto risk=[&](double t) {
        double mean=0,worst=0;
        for (const auto& h:live) {
            int j=h.id;
            const double d=t*slope[j]-slack[j];
            if (d<=0 || mass[j]<=0) continue;
            mean+=v[j]*d;
            worst=std::max(worst,d/mass[j]);
        }
        mean/=total;
        return OpeningGuard{t,scale*mean,scale*std::max(mean,.99*mean+.01*worst)};
    };
    auto safe=[&](const OpeningGuard& r) {
        return r.bound_pct<=.01 && r.stress_pct<=budget;
    };
    OpeningGuard best=risk(1);
    // Every per-hand excess starts at zero and is nondecreasing in t.
    if (!safe(best)) {
        double hi=1;
        best=risk(0);
        for(int i=0;i<32;++i) {
            auto next=risk(.5*(best.mix+hi));
            if (safe(next)) best=next;
            else hi=next.mix;
        }
    }
    if (!best.mix) return {};
    for(auto h:live) {
        int i=h.id;
        if (target[i]==old[i]) continue;
        const double y=std::lerp(old[i],target[i],best.mix);
        response[i][0].prob=1-y;
        response[i][1].prob=y;
    }
    return best;
}
}
