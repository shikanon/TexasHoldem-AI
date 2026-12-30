#pragma once
#include "multi/blueprint_policy.hpp"
#include "hu/decision.hpp"
#include <unordered_map>

namespace multi::fine {
// v7 only changes the compact preflop policy and its research root prior.
// Public position zero is the button, regardless of the table's seat labels.
struct Opening {
    int position=9, to=0;
    Opening next(int seat,int button,hu::Action a) const {
        if (to || a.kind!=hu::Kind::Raise) return *this;
        return {(seat+9-button)%9,a.to};
    }
};
using Key=std::uint64_t;
// Mixed radix, always an exact JSON integer (last digit = 169-class hand).
inline constexpr Key limit=9ULL*5*10*128*9*4*256*4*256*9*9*169;
static_assert(limit < (1ULL<<53));
inline constexpr char format[]="wpk9-preflop-169-v7.1";
inline constexpr unsigned min_support=2;

inline Key key(const Betting& s,bp::Path path,Opening opening,int id,const bp::Choice& d) {
    if (s.street || path.raises>2 || opening.to>=128 || s.pot>=256 || path.flats>=9 ||
        id<0 || id>=169 || !s.can_raise()) return 0;
    const int seat=s.actor, paid=s.bet[seat], price=paid+s.call();
    const int own=paid==0 ? 0 : paid==3 ? 1 : paid==6 ? 2 : paid==opening.to ? 3 : -1;
    if (own<0 || price>=256) return 0;
    // Do not transfer a row across a short call, a capped raise, or an
    // all-in side pot. The coarse menu already clamps its own jam sizes.
    int pending=0, cover=0;
    const int largest=std::max(d.moves[2].to,d.moves[3].to);
    for (int i=0;i<9;++i) if (s.live[i]) {
        if (s.stack[i]+s.bet[i]<=largest) return 0;
        if (i==seat) continue;
        cover=std::max(cover,s.stack[i]+s.paid[i]);
        // Before any raise the big blind still has its option to check.
        pending+=s.bet[i]<price || (!path.raises && s.bet[i]==s.big_blind());
    }
    const int effective=std::min(s.stack[seat]+s.paid[seat],cover);
    const int depth=effective<=35*6 ? 0 : effective<=75*6 ? 1 : effective<=150*6 ? 2 : 3;
    Key k=(seat+9-s.button())%9;
    k=k*5+bp::situation(s,path);
    k=k*10+opening.position;
    k=k*128+opening.to;
    k=k*9+pending;
    k=k*4+depth;
    k=k*256+price;
    k=k*4+own;
    k=k*256+s.pot;
    k=k*9+s.live.count()-1;
    k=k*9+path.flats;
    return k*169+id;
}

struct Row { unsigned visits; bp::Dist p; };
struct Model {
    std::array<std::unordered_map<Key,Row>,6> tables;
    std::string version;
    unsigned seed=0, deals=0;
    static Model load(const std::string& filename);
};

struct Match {
    Key code=0;
    unsigned visits=0;
    double weight=0;
};
inline Match refine(bp::Policy& p,const Model* model,int panel,const Betting& s,
                    bp::Path path,Opening opening,int id) {
    if (!model || panel<0 || panel>=6 || s.street) return {};
    const Key code=key(s,path,opening,id,p.choice);
    if (!code) return {};
    const auto& table=model->tables[panel];
    const auto it=table.find(code);
    if (it==table.end()) return {code};
    const auto& row=it->second;
    const double weight=.85*row.visits/(row.visits+32.);
    auto coarse=p.choice;
    coarse.prior=p.prob;
    p.prob=bp::blend(coarse,row.p,weight);
    return {code,row.visits,weight};
}

// Version checksum independent of JSON whitespace and floating-point rendering.
// Detects accidental corruption. It does not authenticate a third-party file.
using Packed=std::array<Key,5>; // key, visits, first three cumulative masses
struct Checksum {
    Key value=14695981039346656037ULL;
    void add(Key n) { value=(value^n)*1099511628211ULL; }
    Checksum(unsigned seed,unsigned deals) {
        for (char c:format) add(c);
        for (const auto& panel:bp::learned) for (auto word:panel) add(word);
        add(seed);
        add(deals);
    }
    std::string str() const { return std::to_string(value); }
};
} // namespace multi::fine
