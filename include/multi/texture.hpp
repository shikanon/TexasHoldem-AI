#pragma once

#include "hu/game.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cstdint>
#include <stdexcept>

namespace multi {

// Construct once per public prefix, before sampling any private hands.
// The input is the tie-corrected order of *all* board-compatible pairs,
// indexed by 52*low+high. Neither a player's range nor later cards enter it.
class Texture {
    std::uint64_t board = 0, top_cards = 0;
    std::array<unsigned,4> suited{};
    unsigned ranks = 0;
    int count = 0;
    struct Best {
        hu::Hand hand{};
        double pct = 0;
    };
    Best first, second[2], third[2][2];

    static std::uint64_t bit(int c) {
        if (c<0 || c>=52) throw std::invalid_argument("card outside deck");
        return 1ULL << c;
    }
    // The best public combination may need one of our cards, e.g. AsKh
    // on Js8s2s4s cannot face AsKs. Each blocked witness removes at least
    // one more private card. Two such steps always suffice.
    double best_opponent(std::uint64_t mask) const {
        for (int i=0;i<2;++i) if (mask & bit(first.hand[i])) {
            for (int j=0;j<2;++j) if (mask & bit(second[i].hand[j]))
                return third[i][j].pct;
            return second[i].pct;
        }
        return first.pct;
    }
    // Count distinct missing ranks, highest straight first. A completion
    // playing on the board only matters if the hand makes a higher straight.
    int straight_draws(unsigned all) const {
        unsigned shared = 0, draws = 0;
        for (int lo=8;lo>=-1;--lo) {
            const unsigned run = lo<0 ? 0x100fu : 31u << lo; // wheel
            const unsigned missing = run & ~all;
            if (!missing) return 0; // already made, ignore redraws to higher straights
            if (!std::has_single_bit(missing)) continue;
            if (run & (all & ~ranks)) draws |= missing & ~shared;
            else shared |= missing;
        }
        return std::popcount(draws);
    }

public:
    struct View {
        int bucket, response;
        double strength;
        int draw_cards; // one-card structural completions, including dirty outs
    };

    Texture() = default;
    Texture(const hu::Board& prefix, const std::array<double,52*52>& order) {
        if (prefix.empty()) return;
        if (prefix.size()<3 || prefix.size()>5) throw std::invalid_argument("bad board length");
        count = static_cast<int>(prefix.size());
        for (int c:prefix) {
            if (board & bit(c)) throw std::invalid_argument("duplicate board card");
            board |= bit(c);
            ranks |= 1u << (c%13);
            suited[c/13] |= 1u << (c%13);
        }
        if (count==5) return;
        auto best = [&](std::uint64_t blocked) {
            Best out;
            for (int a=0;a<52;++a) for (int b=a+1;b<52;++b) {
                const auto pair = bit(a) | bit(b);
                if ((board | blocked) & pair) continue;
                const double p = order[52*a+b];
                if (p>out.pct) {
                    out = {{a,b},p};
                    if (!blocked) top_cards = 0;
                }
                if (!blocked && p==out.pct) top_cards |= pair;
            }
            if (!(out.pct>0 && out.pct<1)) throw std::invalid_argument("missing public percentiles");
            return out;
        };
        first = best(0);
        for (int i=0;i<2;++i) {
            const auto removed = bit(first.hand[i]);
            second[i] = best(removed);
            for (int j=0;j<2;++j) third[i][j] = best(removed | bit(second[i].hand[j]));
        }
    }

    View classify(hu::Hand hand, double pct) const {
        const auto mask = bit(hand[0]) | bit(hand[1]);
        if (!count || (mask & board) || hand[0]==hand[1] || !(pct>=0 && pct<1))
            throw std::invalid_argument("invalid texture input");
        if (count==5) return {int(pct*32),int(pct*16),pct,0};

        unsigned all = ranks;
        auto suits = suited;
        for (int c:hand) {
            all |= 1u << (c%13);
            suits[c/13] |= 1u << (c%13);
        }
        bool blocker = (mask & top_cards)!=0;
        bool flush = false, fd = false, high_fd = false;
        for (int s=0;s<4;++s) {
            const unsigned own = suits[s] ^ suited[s];
            if (!own || std::popcount(suited[s])<2) continue;
            const bool high = (own & std::bit_floor(0x1fffu ^ suited[s]))!=0;
            blocker |= high;
            if (std::popcount(suits[s])>=5) flush = true;
            if (std::popcount(suits[s])==4) {
                fd = true;
                high_fd = high;
            }
        }
        const int gaps = flush ? 0 : straight_draws(all);
        // An unseen straight rank contributes all four cards, one of which
        // is already in the nine flush cards when the two draws overlap.
        const int cards = fd ? 9 + 3*gaps : 4*gaps;
        if (pct>=best_opponent(mask)) return {64,32,pct,cards};

        // Allocate more resolution in the upper tail in a multiway field.
        constexpr std::array<double,7> cuts{.20,.40,.60,.72,.82,.92,.98};
        const int made = std::upper_bound(cuts.begin(),cuts.end(),pct)-cuts.begin();
        // 0 plain, 1 blocker, 2 single gap, 3 multiple gaps, 4/5 flush
        // draw, 6/7 combined draw. Odd flush codes own the highest free
        // card in that suit. It need not make the overall nuts.
        const int code = fd ? 4+2*(gaps>0)+high_fd : gaps ? (gaps>1 ? 3 : 2) : int(blocker);
        constexpr std::array<int,8> reduced{0,1,1,2,2,3,3,3};
        // Damped continuation proxy for historical likelihood / fallback.
        // Discount the chance of seeing an existing draw card by half.
        // This is not showdown equity or an insurance outs calculation.
        const double miss = 1.-double(cards)/(50-count);
        const double hit = 1.-miss*(count==3 ? 1.-double(cards)/46 : 1.);
        const double strength = pct + (1.-pct)*.5*hit;
        return {8*made+code,4*made+reduced[code],strength,cards};
    }
};
} // namespace multi
