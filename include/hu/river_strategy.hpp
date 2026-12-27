#pragma once
#include "hu/solver.hpp"
#include "hu/opening_guard.hpp"
#include <algorithm>
#include <chrono>
#include <memory>

namespace hu {
// Public information only. One session per seat. Copies share an immutable
// plan, so separate continuations can also be verified by an offline auditor.
class PlanSession {
    using Clock = std::chrono::steady_clock;
    std::shared_ptr<const RiverPlan> active_;
    State root_, last_;
    Ranges weights_{};
    int seat_ = -1;
    bool robust_ = false;
    std::shared_ptr<const PolicyTable> opening_;
    OpeningGuard guard_;


    bool follows(const State& current) const {
        return last_.history.size() <= current.history.size() &&
            std::equal(last_.history.begin(),last_.history.end(),current.history.begin());
    }
    static bool opening_size(const State& root,int amount) {
        auto target=[&](double f) {
            return std::clamp(int(std::lround(root.pot()*f)),root.min_to(),root.max_to());
        };
        return amount==root.max_to() || amount==target(1./3) || amount==target(.75);
    }
public:
    PlanSession() = default;
    explicit PlanSession(bool robust):robust_(robust) {}
    // A single opening distribution for the unacted river. A direct jam
    // has no later decisions. Never reuse its adjustment in an extension.
    void set_opening(const PolicyTable& policy) {
        if (!robust_ || policy.size()!=1326)
            throw std::invalid_argument("invalid opening prior");
        opening_=std::make_shared<const PolicyTable>(policy);
    }
    OpeningGuard guard() const { return guard_; }
    bool robust() const { return robust_; }
    std::string status;
    double gap_pct = -1;
    bool extended = false, reused = false;
    int solves = 0, iterations = 0, locked = 0;

    const PolicyTable* table(const std::vector<int>& prefix) const {
        if (!active_) return nullptr;
        auto it=active_->tables.find(prefix);
        return it==active_->tables.end() ? nullptr : &it->second;
    }
    const PolicyTable* choose(const State& root,const Ranges& ranges,const State& current,int budget_ms,
                              RiverPlan* prepared=nullptr) {
        auto end=Clock::now()+std::chrono::milliseconds(budget_ms);
        auto remaining=[&] {
            return std::max(0,int(std::chrono::duration_cast<std::chrono::milliseconds>(end-Clock::now()).count()));
        };
        current.validate();
        root.validate();
        if (root.street!=3 || current.street!=3 || current.terminal || root.terminal ||
            (root.initial!=10000 && root.initial!=20000) || root.board!=current.board || root.button!=current.button ||
            root.initial!=current.initial || root.history.size()>current.history.size() ||
            (!root.history.empty() && root.history.back().street==3) ||
            !std::equal(root.history.begin(),root.history.end(),current.history.begin()))
            throw std::invalid_argument("river plan requires a matching live public root");
        const bool continuing=active_ && seat_==current.actor && root_==root &&
                              weights_==ranges && follows(current);
        if (!continuing) {
            guard_={};
            active_.reset();
            root_=root;
            weights_=ranges;
            seat_=current.actor;
            solves=0;
            extended=false;
        }
        gap_pct=-1;
        iterations=0;
        if (!continuing) locked=0;
        const int previous_solves=solves;
        reused=false;
        auto fail=[&](const std::string& reason)->const PolicyTable* {
            status=reason;
            active_.reset();
            return nullptr;
        };
        if (budget_ms<=0) return fail("timeout");
        // For a standalone analysis, reproduce each earlier decision this
        // seat would have made. Never reinterpret a past hero action as an
        // opponent bet or insert new choices into an already played policy.
        State at=root;
        std::vector<int> path;
        int prior=0;
        for (size_t i=root.history.size();; ++i) {
            if (at.actor==seat_) {
                if (!table(path)) {
                    if (remaining()<=0) return fail("timeout");
                    const bool outside=active_ || (at.call() && !opening_size(root,path.back()));
                    RiverPlan fresh;
                    const double target=robust_ ? .10 : .30;
                    const int limit=robust_ ? 3200 : 1600;
                    if (outside) {
                        if (path.empty() || path.back()<=0 || at.history.back().seat==seat_)
                            return fail("unsupported_prefix");
                        const RiverPlan empty;
                        fresh=extend_river_plan(root,ranges,at,active_?*active_:empty,remaining(),limit,target);
                    } else if (prepared && prepared->origin==root && !prepared->tables.empty()) {
                        // Only supplied by the multi-range selector for this
                        // exact fresh root. Never substitute for an extension.
                        fresh=std::move(*prepared);
                        prepared=nullptr;
                    } else {
                        fresh=solve_river_plan(root,ranges,remaining(),limit,target,true);
                    }
                    ++solves;
                    if (fresh.root.status!="ok") return fail(fresh.root.status);
                    if (!(fresh.root.error_pct>=0 && fresh.root.error_pct<=.3))
                        return fail("invalid_plan");
                    guard_={};
                    if (robust_ && !outside && path.size()==1 && path[0]==root.max_to()) {
                        if (!opening_) return fail("missing_opening_prior");
                        guard_=guard_opening(root,ranges,*opening_,fresh);
                        if (!(guard_.bound_pct>=0 && guard_.bound_pct<=.01 &&
                              guard_.stress_pct>=0 && guard_.stress_pct<=.1 &&
                              fresh.root.error_pct+guard_.bound_pct<=.3))
                            return fail("invalid_guard");
                    }
                    extended=outside;
                    locked=outside ? prior : 0;
                    active_=std::make_shared<const RiverPlan>(std::move(fresh));
                }
                const auto* policy=table(path);
                if (!policy) return fail("unsupported_prefix");
                if (i==current.history.size()) {
                    if (at!=current) throw std::invalid_argument("river replay mismatch");
                    if (Clock::now()>=end) return fail("timeout");
                    gap_pct=active_->root.error_pct+guard_.bound_pct;
                    iterations=active_->root.iterations;
                    last_=current;
                    reused=continuing && solves==previous_solves;
                    status="ok";
                    return policy;
                }
                const auto action=current.history.at(i).action;
                // All unblocked hands in the public tree have the same menu.
                auto row=std::find_if(policy->begin(),policy->end(),[](const Dist& d){return !d.empty();});
                if (row==policy->end() || std::none_of(row->begin(),row->end(),
                            [&](const Choice& c){return c.action==action;}))
                    return fail("prior_action_outside_plan");
                ++prior;
            }
            if (i>=current.history.size()) throw std::invalid_argument("wrong river actor");
            const auto& event=current.history[i];
            if (event.street!=3 || (event.action.kind!=Kind::Check && event.action.kind!=Kind::Raise))
                throw std::invalid_argument("invalid nonterminal river history");
            path.push_back(event.action.to);
            at.act(event.action);
        }
    }
};
}
