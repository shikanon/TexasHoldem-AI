#pragma once
#include "hu/range.hpp"
#include "hu/solver.hpp"
#include <chrono>

namespace hu {
// All priors use public information only. Preserve the actual bet size for
// replay. Hold the defender's reach fixed across counterfactual comparisons.
class MultiRange {
    std::array<Ranges,3> reaches_{};
    int off_actor_=-1;
    std::size_t events_=0;
    static double inner(const Range& a,const Range& b) {
        return std::inner_product(a.begin(),a.end(),b.begin(),0.);
    }
public:
    bool selected=false;
    std::array<double,3> delta_pct{};
    int off_count=0;
    MultiRange() {
        for (auto& ranges:reaches_) for (auto& r:ranges) r.fill(1);
    }
    static bool accept(const std::array<double,3>& delta) {
        // Percent of pot, one attacking seat. Reject any deterioration in
        // either stress scenario. Reserve at most 0.15 pp for the nominal one.
        return delta[0]<=.15 && std::max(delta[1],delta[2])<0;
    }
    void observe(const State& s,const PolicyTable& table,Action a) {
        if (s.street>=3 || s.history.size()!=events_ || table.size()!=1326 || !s.legal(a))
            throw std::invalid_argument("invalid range prefix");
        ++events_;
        bool off=false;
        for (int i=0;i<1326;++i) {
            if (blocked(hand_of(i),s.board)) continue;
            const auto& d=table[i];
            if (d.empty()) throw std::invalid_argument("missing policy");
            bool missing=false;
            double native=likelihood(d,a,missing);
            double z=0,raise=0;
            int sizes=0;
            double low=0,high=0;
            int l=0,h=s.max_to()+1;
            for (const auto& c:d) {
                z+=std::sqrt(c.prob);
                if (c.action.kind!=Kind::Raise) continue;
                ++sizes;
                raise+=c.prob;
                if (c.action.to<a.to && c.action.to>l) {l=c.action.to;low=c.prob;}
                if (c.action.to>a.to && c.action.to<h) {h=c.action.to;high=c.prob;}
            }
            double flat=std::sqrt(native);
            if (missing) {
                if (!l || h>=s.max_to()) throw std::invalid_argument("unsupported bracket");
                flat=std::lerp(std::sqrt(low),std::sqrt(high),double(a.to-l)/(h-l));
                off=true;
            }
            // Temperature 2 with a small uniform tremble. The third prior
            // discounts exact sizing and permits loose actions on every street.
            double coarse=a.kind==Kind::Raise ? raise/sizes : native;
            reaches_[0][s.actor][i]*=native;
            reaches_[1][s.actor][i]*=.96*flat/z+.04/d.size();
            reaches_[2][s.actor][i]*=.65*coarse+.35/d.size();
        }
        if (off) {++off_count; off_actor_=s.actor;}
        for (auto& ranges:reaches_) normalize(ranges[s.actor],s.board);
    }
    Ranges finish(const State& root,int defender,int budget_ms,RiverPlan* prepared=nullptr) {
        using Clock=std::chrono::steady_clock;
        const auto end=Clock::now()+std::chrono::milliseconds(budget_ms);
        if (root.street!=3 || root.terminal || root.history.size()!=events_ ||
            (defender!=0 && defender!=1) || off_count>1 || off_actor_==defender)
            throw std::invalid_argument("unsupported multi history");
        const int p=1-defender;
        for (auto& ranges:reaches_) for (auto& r:ranges) normalize(r,root.board);
        const auto& nominal=reaches_[0];
        const auto& d=nominal[defender];
        std::array<double,52> card_mass{};
        for (int i=0;i<1326;++i) for (int c:hand_of(i)) card_mass[c]+=d[i];
        Range m{};
        for (int i=0;i<1326;++i) {
            auto [a,b]=hand_of(i);
            m[i]=std::max(0.,1-card_mass[a]-card_mass[b]+d[i]);
        }
        // Combine compatible pair distributions, not independently normalized
        // private ranges. The attacker's own reach does not affect BR CFVs.
        std::array<double,3> weights{.60,.25,.15},mass{};
        auto blend=nominal;
        blend[p].fill(0);
        for (int k=0;k<3;++k) {
            const auto& r=reaches_[k][p];
            mass[k]=inner(m,r);
            if (!(mass[k]>=1e-6)) throw std::invalid_argument("invalid joint mass");
            for (int i=0;i<1326;++i) blend[p][i]+=weights[k]*r[i]/mass[k];
        }
        normalize(blend[p],root.board);
        auto run=[&](const Ranges& r) {
            const auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(end-Clock::now()).count();
            if (ms<=0) throw std::runtime_error("multi budget");
            auto plan=solve_river_plan(root,r,int(ms),3200,.10,true);
            const auto& x=plan.root;
            if (x.status!="ok" || !(x.error_pct>=0 && x.error_pct<=.10))
                throw std::runtime_error("multi solve incomplete");
            if (std::abs(inner(x.br_cfv[p],r[p])/inner(m,r[p])-x.br_ev[p])>1e-6)
                throw std::runtime_error("BR mass mismatch");
            return plan;
        };
        auto base=run(nominal),trial=run(blend);
        Range diff;
        for (int i=0;i<1326;++i) diff[i]=trial.root.br_cfv[p][i]-base.root.br_cfv[p][i];
        for (int k=0;k<3;++k) {
            delta_pct[k]=100.*inner(diff,reaches_[k][p])/mass[k]/root.pot();
            if (!std::isfinite(delta_pct[k])) throw std::runtime_error("nonfinite range delta");
        }
        selected=accept(delta_pct);
        if (prepared) *prepared=std::move(selected?trial:base);
        return selected?blend:nominal;
    }
};
}
