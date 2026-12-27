#pragma once

#include "hu/decision.hpp"
#include "multi/settlement.hpp"
#include <algorithm>
#include <random>

namespace multi {
// Each extra opponent comes from the same residual deck. Index n is the
// fractional showdown share against n random opponents. This is a policy
// feature for simulated future actions, never a replacement for settlement.
using Shares = std::array<double,max_seats>;
inline Shares field_shares(hu::Hand own, hu::Board visible, int opponents, hu::Rng& rng) {
    if (opponents<1 || opponents>=max_seats || visible.size()<3 || visible.size()>5)
        throw std::invalid_argument("invalid field");
    const auto n=visible.size();
    std::uint64_t known=0;
    auto mark = [&](int c) {
        if (c<0 || c>=52 || (known & (1ULL<<c))) throw std::invalid_argument("invalid card");
        known|=1ULL<<c;
    };
    for (int c:own) mark(c);
    for (int c:visible) mark(c);
    visible.resize(5);
    Shares shares{};
    constexpr int trials=12;
    for (int i=0;i<trials;++i) {
        auto mask=known;
        auto take=[&] {
            int c;
            do { c=std::uniform_int_distribution<int>(0,51)(rng); } while (mask & (1ULL<<c));
            mask|=1ULL<<c;
            return c;
        };
        for (auto j=n;j<5;++j) visible[j]=take();
        const int value=hu::rank7(own,visible);
        int tied=1;
        for (int j=1;j<=opponents;++j) {
            const int other=hu::rank7({take(),take()},visible);
            if (other>value) break;
            if (other==value) ++tied;
            shares[j]+=1.0/tied;
        }
    }
    shares[0]=trials;
    for (auto& x:shares) x/=trials;
    return shares;
}

// Price a hypothetical call using only already committed money and the
// actor's call. Do not count uncalled excess or credit the actor with
// inaccessible side pots. Unresolved seats can still contest each layer
// they can cover. Final payoffs always go through the exact room ledger.
struct Quote { double share, price, fair; int available; };
inline Quote quote_call(const Betting& s, const Shares& shares, Fees fees) {
    const int seat=s.actor, call=s.call();
    Chips paid=s.paid;
    paid[seat]+=call;
    Chips levels=paid;
    std::sort(levels.begin(),levels.end());
    const int matched=s.pot+call-(levels.back()-levels[max_seats-2]);
    const int fee=fee_chips(matched,s.big_blind(),true,fees);
    int low=0, available=0, remaining=fee;
    double win=0, even=0;
    // Count pending seats only to the extent that they can still contest a
    // layer. Merge adjacent levels with equal eligibility before rounding.
    Chips gross{}, charged{};
    for (int i=0;i<max_seats-1;++i) {
        const int high=levels[i];
        if (low==high) continue;
        if (high>paid[seat]) break;
        int field=1;
        for (int j=0;j<max_seats;++j)
            if (j!=seat && s.live[j] && s.paid[j]+s.stack[j]>=high) ++field;
        gross[field-1]+=(high-low)*(max_seats-i);
        low=high;
    }
    // Approximate proportional rounding by cumulative gross fraction.
    // Unreachable layers are excluded from proceeds. Exact chip allocation
    // still uses settle() and its actual showdown eligibility.
    int cumulative=0;
    for (int k=max_seats-1;k>=0;--k) if (gross[k]) {
        cumulative+=gross[k];
        charged[k]=fees.allocation==Allocation::MainFirst ? std::min(gross[k],remaining) :
            int(std::int64_t(cumulative)*fee/matched)-(fee-remaining);
        remaining-=charged[k];
        int net=gross[k]-charged[k];
        available+=net;
        win+=shares[k]*net;
        even+=double(net)/(k+1);
    }
    if (!available) return {0,call ? 2. : 0.,0,0};
    return {win/available,double(call)/available,even/available,available};
}
} // namespace multi
