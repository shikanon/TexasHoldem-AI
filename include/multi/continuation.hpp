#pragma once

#include "multi/equity.hpp"
#include <bit>
#include <cmath>
#include <type_traits>
#include <utility>

namespace multi {

// One simulated observer at one visible board prefix. Store comparisons,
// never another agent's private cards. A later branch can remove any subset
// of the originally live players without confusing two equal-sized fields.
struct Continuation {
    static constexpr int trials=12;
    using Mask=std::uint16_t;
    struct Outcome {
        double mass=0;
        Mask ahead=0, tied=0, connected=0;
    };
    std::array<Outcome,trials> draws{};
    Seats live;
    int actor=-1, street=0;
    double ess=0, adjusted_ess=0;
    bool fallback=false, unsupported=false, tempered=false;
};

namespace continuation_detail {
inline unsigned runs(unsigned ranks, bool draw) {
    // Duplicate the ace below the deuce. Only five-card windows 0..9 count.
    const unsigned a=(ranks<<1)|(ranks>>12), b=a>>1, c=a>>2, d=a>>3, e=a>>4;
    if (!draw) return a & b & c & d & e;
    return ((((a & b) | (a & c) | (b & c)) & (d & e)) | ((a & b & c) & (d | e))) & 0x3ffu;
}

struct BoardFeatures {
    unsigned ranks=0, windows=0;
    std::array<int,4> suits{};
    bool draw;
    explicit BoardFeatures(const hu::Board& visible):draw(visible.size()<5) {
        for (int c:visible) {
            ranks|=1u<<(c%13);
            ++suits[c/13];
        }
        windows=runs(ranks,draw);
    }

    // Modest current-pressure modifier only. No access to cards sampled
    // beyond this street. Ignore straight opportunities already on board.
    bool connected(hu::Hand h) const {
        const int x=h[0]/13, y=h[1]/13, need=draw ? 4 : 5;
        const unsigned a=1u<<(h[0]%13), b=1u<<(h[1]%13);
        if (a==b || ((a|b)&ranks)) return true;
        if (suits[x]+1+(x==y)>=need || suits[y]+1>=need) return true;
        const unsigned all=ranks|a|b;
        return (runs(all,draw)&~windows)!=0 || (draw && runs(all,false));
    }
};
} // namespace continuation_detail

// Uniform proposal: relative(seat, sorted_hand) gives the target/uniform ratio.
// Conditional proposal: relative(seat, blocked_mask, rng) samples a compatible
// pair from the public range and returns the range mass that was available.
// Multiplying these normalizers corrects seat order and runout selection.
// Uniform board and deck combinatorics are constant across the trials.
template<class Relative>
Continuation continuation_view(hu::Hand own, hu::Board visible, int actor, Seats live,
                               hu::Rng& rng, Relative&& relative) {
    if (actor<0 || actor>=max_seats || !live[actor] || live.count()<2 ||
        visible.size()<3 || visible.size()>5)
        throw std::invalid_argument("invalid continuation view");
    std::uint64_t known=0;
    auto mark=[&](int c) {
        if (c<0 || c>=52 || (known&(1ULL<<c))) throw std::invalid_argument("invalid continuation card");
        known|=1ULL<<c;
    };
    for (int c:own) mark(c);
    for (int c:visible) mark(c);
    std::array<int,52> deck;
    int size=0;
    for (int c=0;c<52;++c) if (!(known&(1ULL<<c))) deck[size++]=c;
    const continuation_detail::BoardFeatures features(visible);
    const auto n=visible.size();
    visible.resize(5);
    Continuation result;
    result.actor=actor;
    result.street=int(n)-2;
    result.live=live;
    const unsigned opponents=unsigned(live.to_ulong())&~(1u<<actor);
    int positive=0;
    double total=0, squares=0;
    for (auto& row:result.draws) {
        int left=size;
        auto take=[&] {
            const int k=std::uniform_int_distribution<int>(0,left-1)(rng);
            std::swap(deck[k],deck[--left]);
            return deck[left];
        };
        std::uint64_t blocked=known;
        for (auto j=n;j<5;++j) {
            visible[j]=take();
            blocked|=1ULL<<visible[j];
        }
        const int value=hu::rank7(own,visible);
        row.mass=1;
        for (unsigned m=opponents;m;m&=m-1) {
            const int seat=std::countr_zero(m);
            const unsigned bit=1u<<seat;
            hu::Hand hand;
            double weight;
            if constexpr (std::is_invocable_v<Relative,int,std::uint64_t,hu::Rng&>) {
                auto [pair,z]=relative(seat,blocked,rng);
                if (pair[0]<0 || pair[0]>=pair[1] || pair[1]>=52 || !(z>0. && z<=1.00000001))
                    throw std::invalid_argument("invalid conditional draw");
                const auto mask=(1ULL<<pair[0])|(1ULL<<pair[1]);
                if (mask&blocked) throw std::invalid_argument("blocked conditional draw");
                blocked|=mask;
                hand=pair;
                weight=z;
            } else {
                hand={take(),take()};
                if (hand[0]>hand[1]) std::swap(hand[0],hand[1]);
                weight=relative(seat,hand);
            }
            if (!(weight>=0 && weight<=1326.000001))
                throw std::invalid_argument("invalid continuation range");
            row.mass*=weight;
            const int other=hu::rank7(hand,visible);
            if (other>value) row.ahead|=bit;
            if (other==value) row.tied|=bit;
            if (features.connected(hand)) row.connected|=bit;
        }
        positive+=row.mass>0;
        total+=row.mass;
        squares+=row.mass*row.mass;
    }
    // Rescale if the entire joint proposal has tiny mass. Keep the raw
    // concentration for diagnostics even when the final estimate is tempered.
    if (total>0 && total<1e-110) {
        squares=0;
        for (auto& row:result.draws) {
            row.mass/=total;
            squares+=row.mass*row.mass;
        }
        total=1.;
    }
    result.ess=squares>0 ? total*total/squares : 0.;
    result.unsupported=positive==0;
    result.fallback=positive<2;
    if (result.fallback) {
        for (auto& row:result.draws) row.mass=1./Continuation::trials;
        result.adjusted_ess=Continuation::trials;
        return result;
    }
    // Flatten the likelihood adaptively while preserving ordering. A fixed
    // cap of three square-root steps keeps this bounded on very narrow ranges.
    double effective=result.ess;
    for (int step=0;step<3 && effective<4.;++step) {
        result.tempered=true;
        squares=total;
        total=0;
        for (auto& row:result.draws) {
            row.mass=std::sqrt(row.mass);
            total+=row.mass;
        }
        effective=total*total/squares;
    }
    if (effective>=4.) {
        for (auto& row:result.draws) row.mass/=total;
        result.adjusted_ess=effective;
    } else {
        // Retain the remaining range signal while capping concentration.
        // For a mixture with uniform mass, sum(p^2)-1/N scales as trust^2.
        constexpr double flat=1./Continuation::trials;
        const double trust=std::sqrt((.25-flat)/(1./effective-flat));
        for (auto& row:result.draws) row.mass=(1.-trust)*flat+trust*row.mass/total;
        result.adjusted_ess=4.;
    }
    return result;
}

// Quote already committed chips plus this call. Pending opponents may still
// contest layers they can cover, but their future payments are not credited.
// Compute fee on the entire matched pot, including inaccessible side pots.
// If this call closes the hand the projection coincides with settlement.
inline Quote continuation_quote(const Betting& s,const Continuation& v,Fees fees) {
    if (s.done() || s.actor!=v.actor || (s.live & ~v.live).any() || !s.street || s.street!=v.street)
        throw std::invalid_argument("invalid continuation branch");
    const int actor=s.actor, call=s.call();
    const unsigned own=1u<<actor;
    Chips paid=s.paid;
    paid[actor]+=call;
    auto levels=paid;
    std::sort(levels.begin(),levels.end());
    const int matched=s.pot+call-(levels.back()-levels[max_seats-2]);
    const int fee=fee_chips(matched,s.big_blind(),true,fees);
    struct Layer {
        unsigned eligible=0;
        int gross=0, net=0;
        std::int64_t residue=0;
    };
    std::array<Layer,max_seats> layers{};
    int count=0, low=0;
    for (int i=0;i<max_seats-1;++i) {
        // A pending short call may cut a layer in the middle even though
        // the player has not yet put those additional chips into the pot.
        while (low<levels[i]) {
            int high=levels[i];
            unsigned field=0;
            for (int j=0;j<max_seats;++j) if (s.live[j]) {
                const int cap=j==actor ? paid[j] : s.paid[j]+s.stack[j];
                if (cap<=low) continue;
                field|=1u<<j;
                high=std::min(high,cap);
            }
            if (!field) throw std::logic_error("empty projection");
            // Each new mask strictly loses a seat. At most nine layers.
            if (!count || layers[count-1].eligible!=field) layers[count++].eligible=field;
            layers[count-1].gross+=(high-low)*(max_seats-i);
            low=high;
        }
    }
    int remaining=fee;
    for (int k=0;k<count;++k) {
        auto& layer=layers[k];
        const auto product=std::int64_t(fee)*layer.gross;
        const int charge=fees.allocation==Allocation::MainFirst ? std::min(remaining,layer.gross) :
                         int(product/matched);
        layer.net=layer.gross-charge;
        layer.residue=product%matched;
        remaining-=charge;
    }
    while (remaining>0) {
        auto it=std::max_element(layers.begin(),layers.begin()+count,
            [](const Layer& a,const Layer& b){return a.residue<b.residue;});
        if (it==layers.begin()+count || !it->residue) throw std::logic_error("invalid fee residues");
        --it->net;
        it->residue=0;
        --remaining;
    }

    unsigned earlier=0, leaders=0;
    for (int j=(s.button()+1)%max_seats;j!=actor;j=(j+1)%max_seats) earlier|=1u<<j;
    if (call) {
        const int target=*std::max_element(s.bet.begin(),s.bet.end());
        for (int j=0;j<max_seats;++j)
            if (s.live[j] && s.bet[j]==target) leaders|=1u<<j;
    }
    // Reuse the joint samples when bets vary, with a bounded tilt on
    // hypothetical holdings of seats that matched the current high wager.
    const double pressure=leaders ? double(call)/(s.pot+call)/std::popcount(leaders) : 0.;
    int available=0;
    double win=0, even=0;
    for (int k=0;k<count;++k) {
        const auto& layer=layers[k];
        const unsigned eligible=layer.eligible;
        if (!(eligible&own) || !layer.net) continue;
        available+=layer.net;
        even+=double(layer.net)/std::popcount(eligible);
        double sum=0, earned=0;
        for (const auto& row:v.draws) {
            const double mass=row.mass*(1.+pressure*std::popcount(row.connected&leaders));
            sum+=mass;
            if (row.ahead&eligible) continue;
            const unsigned ties=row.tied&eligible;
            const int winners=1+std::popcount(ties);
            const int extra=layer.net%winners>std::popcount(ties&earlier);
            earned+=mass*(layer.net/winners+extra);
        }
        win+=earned/sum;
    }
    if (!available) return {0,call ? 2. : 0.,0,0};
    return {win/available,double(call)/available,even/available,available};
}
} // namespace multi
