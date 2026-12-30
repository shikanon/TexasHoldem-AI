#pragma once
// Heads-up all-in showdown counts, conditioned only on the two hands. The
// range weights are learned elsewhere. Unobserved mucked cards are unknown.
#include "hu/game.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cstdint>
#include <fstream>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

namespace wpk2::equity {
using hu::Hand;
constexpr uint32_t boards = 1712304; // choose(48, 5)
constexpr uint32_t classes = 47008;
struct Id { uint32_t number; bool reverse; };
struct Count {
    uint32_t win, tie;
    uint32_t lost() const { return boards - win - tie; }
    bool operator==(const Count&) const = default;
};
struct Entry { uint32_t key; Count count; };
static_assert(sizeof(Entry) == 12);
static_assert(std::endian::native == std::endian::little);

// The signature of a suit contains the two sets of ranks, with ownership.
// Sorting these signatures canonically labels suits even if both hands are
// pairs. Equal signatures give exactly the same sorted cards after relabeling.
inline uint32_t ordered(Hand a, Hand b) {
    std::array<uint32_t,4> mask{};
    for (int i:a) mask[i/13] |= 1u << (13+i%13);
    for (int i:b) mask[i/13] |= 1u << (i%13);
    auto map_card = [&](int i) {
        auto s = i/13;
        int suit = 0;
        for (int j=0;j<4;++j) suit += mask[j]>mask[s] || (mask[j]==mask[s] && j<s);
        return uint32_t(13*suit+i%13);
    };
    auto pair = [&](Hand h) {
        auto x=map_card(h[0]), y=map_card(h[1]);
        return (std::min(x,y)<<6)|std::max(x,y);
    };
    return (pair(a)<<12)|pair(b);
}
inline Id canonical(Hand a, Hand b) {
    auto x=ordered(a,b), y=ordered(b,a);
    return {std::min(x,y),x>y};
}
inline std::array<Hand,2> decode(uint32_t k) {
    return {Hand{int(k>>18),int(k>>12&63)},Hand{int(k>>6&63),int(k&63)}};
}
inline void require(bool yes,const char* what){
    if(!yes)throw std::runtime_error(what);
}
constexpr std::array<uint32_t,4> header{0x31455148u,1,classes,boards};
// Detect accidental truncation or damage locally. The distribution also
// binds the complete artifact by SHA-256 in the experiment manifest.
inline uint64_t checksum(const std::vector<Entry>& rows){
    uint64_t n=14695981039346656037ull;
    for(const auto& row:rows) for(uint32_t v:{row.key,row.count.win,row.count.tie})
        n=(n^v)*1099511628211ull;
    return n;
}
struct Table {
    std::vector<Entry> rows;
    uint64_t stamp=0;
    explicit Table(const std::string& file):rows(classes) {
        std::ifstream in(file,std::ios::binary);
        auto h=header;
        require(bool(in.read(reinterpret_cast<char*>(h.data()),sizeof(h)))&&h==header&&
            bool(in.read(reinterpret_cast<char*>(rows.data()),sizeof(Entry)*rows.size()))&&
            bool(in.read(reinterpret_cast<char*>(&stamp),sizeof(stamp)))&&
            in.peek()==EOF&&stamp==checksum(rows),"incomplete showdown table");
        uint32_t prev=0;
        for(const auto& e:rows){
            auto [a,b]=decode(e.key);
            require(e.key>prev&&a[0]<a[1]&&a[1]<52&&b[0]<b[1]&&b[1]<52&&
                a[0]!=b[0]&&a[0]!=b[1]&&a[1]!=b[0]&&a[1]!=b[1]&&
                canonical(a,b).number==e.key&&e.count.win<=boards&&e.count.tie<=boards-e.count.win,
                "invalid showdown entry");
            prev=e.key;
        }
    }
    Count get(Hand us,Hand them) const {
        auto id=canonical(us,them);
        auto i=std::lower_bound(rows.begin(),rows.end(),id.number,[](const Entry& e,uint32_t k){return e.key<k;});
        require(i!=rows.end()&&i->key==id.number,"matchup outside table");
        auto c=i->count;
        return id.reverse?Count{c.lost(),c.tie}:c;
    }
};
} // namespace wpk2::equity
