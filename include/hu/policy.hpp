#pragma once
#include "hu/game.hpp"
#include <cmath>
#include <stdexcept>
namespace hu {
struct Choice { Action action; double prob; };
using Dist=std::vector<Choice>;
using Range=std::array<double,1326>;
using Ranges=std::array<Range,2>;
using PolicyTable=std::vector<Dist>; // size 1326, public card conflicts empty
inline int combo(int a, int b) {if(a>b) std::swap(a,b);return a*(103-a)/2+b-a-1;}
inline int combo(Hand h){return combo(h[0],h[1]);}
inline Hand hand_of(int id){if(id<0||id>=1326)throw std::invalid_argument("combo index");int a=0;while(id>=51-a){id-=51-a;++a;}return {a,a+1+id};}
inline bool blocked(Hand h,const Board& b){for(int c:b) if(h[0]==c||h[1]==c)return true;return false;}
inline void add(Dist& d,Action a,double p){for(auto& x:d)if(x.action==a){x.prob+=p;return;}d.push_back({a,p});}
inline double prob(const Dist& d,Action a){for(auto x:d)if(x.action==a)return x.prob;return 0;}
}
