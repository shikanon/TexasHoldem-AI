#pragma once
#include "wpk9_history/style.hpp"
#include "wpk9_v2/policy.hpp"

// Anonymous, completed-hand statistics. The same representation is used
// when generating counterfactual training labels and in the decision worker.
namespace wpk2::table {
using Counters=std::array<history::Counter,9>;
using Seat=std::array<float,20>;
struct Input {
    Vector state;
    std::array<Seat,8> seats;
};
static_assert(sizeof(Input)==272*sizeof(float));

inline bool eligible(const Betting& s,const Path& path,const Menu& m){
    const auto& t=path.st[0];
    if(s.street||m.dominated||m.closing||!s.can_raise()||m.allin||
       s.live.count()<3||s.stack[s.actor]<=m.call||t.raises>1||t.to>60||
       ((t.raised|t.checked|t.called)&(1u<<s.actor)))return false;
    // Match the frozen t7pd schedule. Leave every refined decision alone.
    if(t.raises&&s.live.count()<=6&&m.pot>=40)return false;
    return true;
}
inline Input context(const Betting& s,const Path& p,const Cards& cards,const Menu& m,
                     const Counters& counts,bool hidden){
    Input out{};
    out.state=features(s,p,cards,m,0);
    const auto& t=p.st[0];
    for(int i=1;i<9;++i){
        const int a=(s.actor+i)%9;
        auto& x=out.seats[i-1];
        const auto v=counts[a].features();
        if(!hidden){
            for(int j=0;j<12;++j)x[j]=v[2*j];
            x[12]=v[1];
            x[13]=v[13];
        }
        x[14]=float(s.bet[a])/m.pot;
        x[15]=clip(std::log1p(float(s.stack[a])/m.pot)/4,0,2);
        x[16]=bool((t.raised|t.called|t.checked)&(1u<<a));
        x[17]=float(position(a,s.button()))/8;
        x[18]=t.last==a;
        x[19]=s.live[a];
    }
    return out;
}
struct Row {
    Input input;
    std::array<float,5> gain{},down{},steal{},pressure{},mask{};
    Probs base{};
    // All trailing slots are for diagnostics, never inputs to the model.
    std::array<float,17> info{};
};
static_assert(sizeof(Row)==320*sizeof(float));
} // namespace wpk2::table
