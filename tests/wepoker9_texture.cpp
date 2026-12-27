#include "multi/texture.hpp"

#include <iostream>
#include <string_view>

namespace {
using hu::Board;
using multi::Texture;

void check(bool test, const char* why) {
    if (!test) throw std::runtime_error(why);
}

Board cards(std::string_view s) {
    Board b;
    for (std::size_t i=0;i<s.size();i+=2) b.push_back(hu::card(s.substr(i,2)));
    return b;
}

// Use the actual best-five order and tie midpoints for each new prefix.
struct Fixture {
    std::array<double,52*52> pct{};
    Texture texture;
    explicit Fixture(const Board& b) {
        std::vector<std::pair<int,int>> values;
        for (int a=0;a<52;++a) for (int c=a+1;c<52;++c) {
            if (std::find(b.begin(),b.end(),a)!=b.end() ||
                std::find(b.begin(),b.end(),c)!=b.end()) continue;
            int score = 0;
            if (b.size()==5) score = hu::rank7({a,c},b);
            else {
                Board six = b;
                six.push_back(a);
                six.push_back(c);
                for (std::size_t skip=0;skip<six.size();++skip) {
                    std::array<int,5> five{};
                    std::size_t j=0;
                    for (std::size_t i=0;i<six.size();++i)
                        if (six.size()==5 || i!=skip) five[j++]=six[i];
                    score = std::max(score,hu::rank5(five));
                    if (six.size()==5) break;
                }
            }
            values.emplace_back(score,52*a+c);
        }
        std::sort(values.begin(),values.end());
        for (std::size_t i=0,j;i<values.size();i=j) {
            for (j=i+1;j<values.size() && values[i].first==values[j].first;++j) {}
            for (auto k=i;k<j;++k) pct[values[k].second]=double(i+j)/(2*values.size());
        }
        texture = Texture(b,pct);
    }
    Texture::View operator()(int a,int b) const {
        return texture.classify({a,b},pct[52*std::min(a,b)+std::max(a,b)]);
    }
    Texture::View operator()(std::string_view s) const {
        return (*this)(hu::card(s.substr(0,2)),hu::card(s.substr(2,2)));
    }
};

void invariant(const Board& b) {
    const Fixture original(b);
    std::array<int,4> suits{0,1,2,3};
    do {
        auto map = [&](int card) { return 13*suits[card/13] + card%13; };
        Board permuted;
        for (auto c:b) permuted.push_back(map(c));
        const Fixture other(permuted);
        for (int a=0;a<52;++a) for (int c=a+1;c<52;++c) {
            const double pct=original.pct[52*a+c];
            if (!pct) continue;
            const auto x=original(a,c), y=other(map(c),map(a));
            check(x.bucket==y.bucket && x.response==y.response && x.strength==y.strength &&
                  x.draw_cards==y.draw_cards,"suit or hand order bias");
            check(x.bucket>=0 && x.bucket<=64 && x.response>=0 && x.response<=32 &&
                  x.strength>=pct && x.strength<1,"abstraction bounds");
            if (b.size()==5) check(x.bucket==int(32*pct) && x.response==int(16*pct) &&
                                    x.strength==pct && x.draw_cards==0,"river changed");
            else if (std::is_sorted(suits.begin(),suits.end())) {
                // Compare the constant-time nut test to all disjoint opponents.
                bool nuts=true;
                for (int i=0;i<52 && nuts;++i) for (int j=i+1;j<52;++j)
                    if (i!=a && j!=a && i!=c && j!=c && original.pct[52*i+j]>pct) {
                        nuts=false;
                        break;
                    }
                check((x.bucket==64)==nuts && (x.response==32)==nuts,"nut oracle");
            }
        }
    } while (std::next_permutation(suits.begin(),suits.end()));
}
} // namespace

int main() {
    const Fixture flop(cards("Js8s2d"));
    const auto dry=flop("AhKh"), block=flop("AsKh"), fd=flop("AsKs");
    check(dry.bucket%8==0 && block.bucket%8==1 && fd.bucket%8==5 &&
          dry.response!=block.response && block.response!=fd.response,"tied AK variants merged");
    check(dry.strength==block.strength && block.strength<fd.strength && fd.draw_cards==9,
          "blocker alone credited as immediate draw");
    check(flop("JcJh").bucket==64 && flop("JdJc").response==32 &&
          flop("8h8d").bucket!=64,"all top ties must be isolated");
    check(flop("Jc3h").bucket%8==1,"top set blocker");
    check(flop("9sTs").draw_cards==15 && flop("9sTs").bucket%8==6,
          "straight/flush overlap");
    check(flop("Ks6s").bucket%8==4,"low flush draw");
    check(Fixture(cards("2s5sKd"))("As4s").draw_cards==12,"wheel and high flush overlap");
    check(Fixture(cards("Ac8c2h"))("Kc6c").bucket%8==5,"ace exposed");
    check(Fixture(cards("3h5d7s"))("6c9d").draw_cards==8,"double gutshot");
    check(Fixture(cards("AcKdQdJs"))("9h8c").draw_cards==0,"board wins straight tie");
    check(Fixture(cards("3s4d5h6c"))("8sTd").draw_cards==4,"private higher straight");
    check(Fixture(cards("Js8s2s4s"))("AhKh").draw_cards==0,"shared flush");
    check(Fixture(cards("Js8s2s4s"))("AsKh").bucket==64,"made nut flush");
    for (const auto board:{"Js8s2d","3s4d5h6c","Js8s2s4s","Js8s2s4sKd"}) invariant(cards(board));
    std::cout << "WPK9 texture OK — 24 suit permutations, draws, blockers, nuts, river\n";
}
