// Deterministic independent stress-prior check. No model and no network.
#include "hu/decision.hpp"
#include "hu/solver.hpp"
// Observe both calls in this test translation unit. Re-solving from rounded
// probabilities would test DCFR trajectory agreement, not CFV reweighting.
namespace hu {
struct Capture { Ranges prior; SolveResult result; };
static std::vector<Capture> observed;
static RiverPlan capture_plan(const State& s,const Ranges& prior,int ms,int it,double eps,bool wide) {
    auto plan=solve_river_plan(s,prior,ms,it,eps,wide);
    observed.push_back({prior,plan.root});
    return plan;
}
}
#define solve_river_plan capture_plan
#include "hu/multi_range.hpp"
#undef solve_river_plan
#include <iostream>
using namespace hu;

namespace {
void need(bool ok,int line=__builtin_LINE()) {
    if (!ok) throw std::runtime_error("multi-range test failed at "+std::to_string(line));
}
void near(double a,double b,int line=__builtin_LINE()) {
    if (std::abs(a-b)>1e-7) std::cerr<<a<<" vs "<<b<<std::endl;
    need(std::isfinite(a) && std::abs(a-b)<1e-7,line);
}
template<typename F> void reject(F f) {
    try {f();} catch(const std::invalid_argument&) {return;}
    throw std::runtime_error("accepted invalid prefix");
}

// Give only the opening decision information about the hidden hand. All
// subsequent actions are forced, so we can compute each stress prior by hand.
void examine(int stack,bool outside) {
    State s=State::start(0,stack);
    const Board board=parse_cards("Ad2h4c5s7h");
    MultiRange selector;
    std::array<Range,3> expected{};
    const Action open{Kind::Raise,outside?400:325};
    for (auto a:{open,Action{Kind::Call},Action{},Action{},Action{},Action{}}) {
        PolicyTable table(1326);
        for (int i=0;i<1326;++i) {
            auto h=hand_of(i);
            if (blocked(h,s.board)) continue;
            if (!s.history.empty()) { table[i]={{a,1}};continue; }
            double left=h[0]%13>=9?.72:.04;
            double right=h[0]%13>=9?.06:.16;
            double fold=1-left-right;
            table[i]={{{Kind::Fold},fold},{{Kind::Raise,325},left},{{Kind::Raise,475},right}};
            double w=outside?.5:1.;
            expected[0][i]=w*left+(1-w)*right;
            expected[1][i]=.96*(w*std::sqrt(left)+(1-w)*std::sqrt(right))/
                           (std::sqrt(fold)+std::sqrt(left)+std::sqrt(right))+.04/3;
            expected[2][i]=.65*(left+right)/2+.35/3;
        }
        selector.observe(s,table,a);
        advance(s,a,board);
    }
    need(selector.off_count==int(outside));
    if (outside) reject([&]{selector.finish(s,0,30000);});
    observed.clear();
    RiverPlan prepared;
    auto chosen=selector.finish(s,1,30000,&prepared);
    need(prepared.origin==s && prepared.root.status=="ok" && !prepared.tables.empty());
    Range defender;
    defender.fill(1);
    normalize(defender,board);
    std::array<double,3> mass{};
    for (auto& r:expected) normalize(r,board);
    // Enumerate all compatible private pairs without the production blocker shortcut.
    for (int i=0;i<1326;++i) if (defender[i]) {
        auto [a,b]=hand_of(i);
        for (int j=0;j<1326;++j) if (defender[j]) {
            auto [c,d]=hand_of(j);
            if (a==c || a==d || b==c || b==d) continue;
            for (int k=0;k<3;++k) mass[k]+=expected[k][i]*defender[j];
        }
    }
    Range mixture;
    for (int i=0;i<1326;++i)
        mixture[i]=.60*expected[0][i]/mass[0]+.25*expected[1][i]/mass[1]+.15*expected[2][i]/mass[2];
    normalize(mixture,board);
    need(observed.size()==2);
    auto& original=observed[0].result;
    auto& trial=observed[1].result;
    for (int i=0;i<1326;++i) {
        near(observed[0].prior[0][i],expected[0][i]);
        near(observed[1].prior[0][i],mixture[i]);
        for (auto& item:observed) near(item.prior[1][i],defender[i]);
        near(prepared.root.br_cfv[0][i],observed[selector.selected].result.br_cfv[0][i]);
    }
    need(original.status=="ok" && trial.status=="ok");
    for (int k=0;k<3;++k) {
        double change=0;
        for (int i=0;i<1326;++i)
            change+=expected[k][i]*(trial.br_cfv[0][i]-original.br_cfv[0][i]);
        near(selector.delta_pct[k],100*change/mass[k]/s.pot());
    }
    for (int i=0;i<1326;++i) {
        near(chosen[0][i],selector.selected?mixture[i]:expected[0][i]);
        near(chosen[1][i],defender[i]);
    }
}
}
int main() {
    need(MultiRange::accept({.15,-.1,-.01}));
    need(!MultiRange::accept({.150001,-100,-100}));
    need(!MultiRange::accept({0,0,-.001}));
    need(!MultiRange::accept({-.1,-.2,.01}));
    MultiRange model;
    reject([&]{model.observe(State{},PolicyTable{},Action{Kind::Call});});
    PolicyTable bad(1326,Dist{{{Kind::Raise,300},.1},{{Kind::Raise,10000},.9}});
    reject([&]{model.observe(State{},bad,{Kind::Raise,400});});
    examine(10000,false);
    examine(20000,true);
    std::cout<<"Multi: independent priors, blockers, selection and stack checks passed\n";
}
