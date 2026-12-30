#include "wpk9_river/solver.hpp"
#include <iostream>
#include <cassert>
#include <random>
using namespace wpk2::river;
using namespace wpk2;

namespace {
void close(double a,double b,double eps=1e-8){assert(std::abs(a-b)<eps);}
void projection(const Public& d){
    Row w;
    std::mt19937 g(95481);
    for(auto& v:w)v=(g()%50==0?1.25:0)+double(g()%65000)*.00000001;
    for(const Payout pay:{Payout{-37,4,155},Payout{2,2,2},Payout{0,-1,10},Payout{1,0,0}}){
        auto fast=d.pay(w,pay);
        for(int i=0;i<size;++i){
            double naive=0;
            int count=0;
            for(int j=0;j<size;++j)if(!(mask(d.hand[i])&mask(d.hand[j]))){
                int cmp=1+(d.rank[i]>d.rank[j])-(d.rank[i]<d.rank[j]);
                naive+=w[j]*pay[cmp];++count;
            }
            assert(count==990);
            close(naive,fast[i]);
        }
    }
}
void laws(const Node& n) {
    for(int i=0;i<size;++i){
        double total=0,predicted=0;
        for(auto& e:n.edges){
            total+=e.policy[i];predicted+=e.fixed[i];
            assert(e.policy[i]>=0&&e.fixed[i]>=0&&e.regret[i]>=0);
        }
        close(total,1.);
        if(n.role)close(predicted,1.);
    }
    for(auto& e:n.edges)if(e.next)laws(*e.next);
}
// Enumeration independent of prefix sums and traversal direction. Compute
// the utility for one known hand against the full fixed/free mixture.
double pair_value(const Node& n,int i,int j,int cmp,bool fixed){
    double v=0;
    for(auto& e:n.edges){
        double p=n.role?(fixed?e.fixed[j]:e.policy[j]):e.policy[i];
        double q=e.next?pair_value(*e.next,i,j,cmp,fixed):e.money[cmp];
        v+=p*q;
    }
    return v;
}
void chance(Solver& g){
    auto& d=g.pub;
    auto own=Solver::unit_mass();
    auto cf=g.traverse<Average>(*g.tree,0,g.flow(0,g.robust),own,0);
    for(int i=0;i<size;i+=57){
        double brute=0;
        for(int j=0;j<size;++j)if(!(mask(d.hand[i])&mask(d.hand[j]))){
            int cmp=1+(d.rank[i]>d.rank[j])-(d.rank[i]<d.rank[j]);
            brute+=d.reach[1][j]*(g.robust*pair_value(*g.tree,i,j,cmp,false)+
                              (1-g.robust)*pair_value(*g.tree,i,j,cmp,true));
        }
        close(cf[i],brute);
    }
    close(g.value<Average>(0,1.),-g.value<Average>(1,1.));
}
// Royal board: no private outcome is relevant. Even under a split the
// adversary may change the room fee. Solve that tree by scalar minimax.
double tie_minimax(const Node& n){
    double v=n.role?1e30:-1e30;
    for(auto& e:n.edges){
        double q=e.next?tie_minimax(*e.next):e.money[1];
        v=n.role?std::min(v,q):std::max(v,q);
    }
    return v;
}
}

int main(int argc,char** argv){
    assert(argc==2);
    Bundle model(argv[1]);
    Deadline clock{Clock::now()+std::chrono::seconds(60)};
    Start initial{{},Seats(511),8,3,6,3};
    initial.stack.fill(600);
    Betting s(initial);
    History hist;
    Path path;
    auto apply=[&](Action a){
        hist.push_back({s,path,a});
        path.add(s,a);
        s.act(s.actor,a);
    };
    apply({Kind::Raise,18});
    for(int i=0;i<7;++i)apply({Kind::Fold});
    apply({Kind::Call});
    for(int i=0;i<4;++i)apply({Kind::Check});
    assert(s.street==3&&s.actor==1&&s.live.count()==2);
    for(auto board:std::vector<Board>{{12,5,33,18,23},{8,9,10,11,12},{26,13,12,19,27}}){
        for(int panel:{0,2}){
            Public data(s,model,board,panel,hist,clock);
            projection(data);
            double prior_gap=0;
            for(double ratio:{0.,.5,1.}){
                Solver game(data,model,s,path,panel,ratio,clock);
                auto start=game.report(*game.tree,0,0);
                game.solve(64);
                auto end=game.report(*game.tree,0,64);
                chance(game);laws(*game.tree);
                assert(end.lower<=end.expected+1e-7&&end.upper>=end.expected-1e-7);
                const double gap=end.upper-end.lower;
                if(ratio==0)close(end.expected,end.fit);
                if(ratio==1)close(end.lower,end.defense);
                assert(end.upper<=start.upper+1e-4&&end.lower>=start.lower-1e-4);
                assert(gap<.08*s.pot);
                if(board[0]==8){
                    assert(data.ends.size()==1);
                    if(ratio==1.){
                        double truth=tie_minimax(*game.tree);
                        assert(end.lower<=truth+1e-6&&truth<=end.upper+1e-6);
                    }
                }
                if(ratio==0)prior_gap=end.defense;
                if(ratio==1)assert(end.defense>=prior_gap-.08*s.pot);
                std::cout<<"OK "<<board[0]<<" "<<panel<<" "<<ratio<<" "<<end.nodes<<" "
                         <<end.lower<<".."<<end.upper<<" gap="<<gap<<"\n";
            }
        }
    }
}
