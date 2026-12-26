// Enumerate small supports and compute each private-hand best response
// directly from game payoffs. Neither the sorted sweeps nor the guard's
// affine CFV formula is needed for these checks.
#include "hu/opening_guard.hpp"
#include <iostream>
#include <limits>

using namespace hu;
namespace {
void check(bool ok) {
    if (!ok) throw std::runtime_error("opening guard test failed");
}
void near(double x,double y) { check(std::abs(x-y)<1e-7); }
template<class F>
void rejects(F f) {
    try { f(); } catch (const std::exception&) { return; }
    throw std::runtime_error("invalid guard input accepted");
}

using Reach = std::vector<std::pair<int,double>>;
double br(const RiverPlan& plan,State s,int player,int hand,const Reach& reach,
          std::vector<int> path={}) {
    if (s.terminal) {
        double value=0;
        for (auto [other,w]:reach) {
            std::array<Hand,2> cards;
            cards[player]=hand_of(hand);
            cards[1-player]=hand_of(other);
            value+=w*s.payoff(player,cards);
        }
        return value;
    }
    const auto& table=plan.tables.at(path);
    double value=s.actor==player ? -1e9 : 0;
    for (const auto& choice:table.at(hand)) {
        auto next=s;
        next.act(choice.action);
        auto below=path;
        below.push_back(choice.action.to);
        auto weights=reach;
        if (s.actor!=player)
            for (auto& [other,w]:weights) w*=prob(table.at(other),choice.action);
        const double child=br(plan,next,player,hand,weights,below);
        if (s.actor==player) value=std::max(value,child);
        else value+=child;
    }
    return value;
}

int id(const char* x,const char* y) { return combo(card(x),card(y)); }
void run(int button) {
    State s=State::start(button);
    s.act({Kind::Raise,3000});
    s.act({Kind::Call});
    Board b={card("2d"),card("3s"),card("4h")};
    s.reveal(b);
    for (auto x:{card("8c"),card("Kc")}) {
        s.act({Kind::Check});
        s.act({Kind::Check});
        b.push_back(x);
        s.reveal(b);
    }
    const int a=s.actor,def=1-a;
    const int nuts=id("5s","6s"),air=id("Th","Jh");
    const int good=id("Kh","Qd"),blocker=id("5s","Qh"),weak=id("8s","9d");
    Ranges ranges{};
    ranges[a][nuts]=3;
    ranges[a][air]=4;
    ranges[def][good]=5;
    ranges[def][blocker]=1;
    ranges[def][weak]=4;
    const auto plan=solve_river_plan(s,ranges,30000);
    check(plan.root.status=="ok");
    Ranges weights=ranges;
    for (auto& r:weights) normalize(r,s.board);
    const auto key=std::vector<int>{s.max_to()};
    PolicyTable net(1326);
    for (int i=0;i<1326;i++) if (!blocked(hand_of(i),s.board))
        net[i]={{{Kind::Check},1}};
    auto copy=plan;
    check(guard_opening(s,ranges,net,copy).mix==0);
    // Two opposite model posteriors. A holding that excludes the only
    // predicted jam must keep its old response even if it has prior mass.
    bool restricted=false,changed=false;
    for (int j:{air,nuts}) {
        auto fresh=plan;
        auto model=net;
        model[j]={{{Kind::Raise,s.max_to()},1}};
        auto r=guard_opening(s,ranges,model,fresh);
        check(r.mix>=0 && r.mix<=1 && r.bound_pct>=0 && r.bound_pct<=.01 &&
              r.stress_pct>=r.bound_pct && r.stress_pct<=.10 &&
              plan.root.error_pct+r.stress_pct<=.30+1e-12);
        near(fresh.root.error_pct,plan.root.error_pct);
        check(fresh.root.br_cfv==plan.root.br_cfv);
        for (int i=0;i<1326;i++) {
            if (blocked(hand_of(i),s.board)) {
                check(fresh.tables.at(key)[i].empty());
                continue;
            }
            const auto& d=fresh.tables.at(key)[i];
            const double old=prob(plan.tables.at(key)[i],{Kind::Call});
            const double now=prob(d,{Kind::Call});
            near(now+prob(d,{Kind::Fold}),1.);
            if (!ranges[def][i] || (i==blocker && j==nuts)) near(old,now);
            else near(now,std::lerp(old,double(j==air),r.mix));
            changed|=std::abs(old-now)>1e-8;
        }
        restricted|=r.mix>0 && r.mix<1;
        double total=0,worst=0;
        for (int p:{a,def}) for (int i=0;i<1326;i++) if (weights[p][i]) {
            Reach reach;
            double m=0;
            auto h=hand_of(i);
            for (int k=0;k<1326;k++) if (weights[1-p][k] && !blocked(hand_of(k),{h[0],h[1]})) {
                reach.emplace_back(k,weights[1-p][k]);
                m+=weights[1-p][k];
            }
            const double before=br(plan,s,p,i,reach);
            near(plan.root.br_cfv[p][i],before);
            const double diff=br(fresh,s,p,i,reach)-before;
            if (p==def) near(diff,0.);
            else {
                worst=std::max(worst,diff/m);
                total+=weights[p][i]*diff/plan.root.compatible_mass;
            }
        }
        check(50*total/s.pot()<=r.bound_pct+1e-8);
        check(50*(.99*total+.01*worst)/s.pot()<=r.stress_pct+1e-8);
    }
    check(changed && restricted);
    auto bad=net;
    bad[nuts].front().prob=std::numeric_limits<double>::quiet_NaN();
    rejects([&]{ guard_opening(s,ranges,bad,copy); });
    rejects([&]{ guard_opening(s,ranges,{},copy); });
    auto after=s;
    after.act({Kind::Check});
    rejects([&]{ guard_opening(after,ranges,net,copy); });
    copy.root.status="timeout";
    rejects([&]{ guard_opening(s,ranges,net,copy); });
}
}
int main() {
    run(0);
    run(1);
    std::cout<<"Opening jam guard: independent BR, stress bounds, blockers and validation passed\n";
}
