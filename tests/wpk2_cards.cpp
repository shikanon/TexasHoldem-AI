#include "wpk9_v2/cards.hpp"
#include <iostream>
#include <numeric>
#include <random>
#include <cassert>
using namespace wpk2;
int oracle(Hand h,const Board& b) {
    if(b.size()==5)return hu::rank7(h,b);
    std::array<int,5> all{h[0],h[1],b[0],b[1],b[2]};
    int best=hu::rank5(all);
    if(b.size()==4)for(auto& t:all){int old=t;t=b[3];best=std::max(best,hu::rank5(all));t=old;}
    return best;
}
int main(){
    std::mt19937_64 gen(987312);
    std::array<int,52> deck;
    std::iota(deck.begin(),deck.end(),0);
    for(int i=0;i<12000;++i){
        std::shuffle(deck.begin(),deck.end(),gen);
        Hand h{deck[0],deck[1]};
        Board b(deck.begin()+2,deck.begin()+5+i%3);
        auto c=Cards(h,b);
        assert(c.rank==oracle(h,b));
        int ties=0,wins=0,loss=0;
        for(int a=int(b.size())+2;a<52;++a)for(int k=a+1;k<52;++k) {
            auto v=oracle({deck[a],deck[k]},b);
            ties+=v==c.rank; wins+=v<c.rank; loss+=v>c.rank;
        }
        assert(c.made.tie==ties&&c.made.win==wins&&c.made.lose==loss);
        for(int& v:b)v=(v+13)%52;
        assert(c.x==Cards({(h[1]+13)%52,(h[0]+13)%52},b).x);
    }
    std::cout<<"PASS 12000 public strength histograms, hand ranks, blockers and suit symmetry\n";
}
