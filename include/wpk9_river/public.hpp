#pragma once
// Small public river games. None of the construction, regret updates, or best
// responses takes the player's actual hole cards as input.
#include "wpk9_v2/resolve.hpp"
#include <memory>

namespace wpk2::river {
using namespace look;
inline constexpr int size=1081; // C(47,2), including every possible hand of the solver
using Row=std::array<double,size>;
struct Timeout {};
inline void within(Deadline d){if(d.expired())throw Timeout{};}
inline void ensure(bool v){if(!v)throw std::logic_error("invalid river tree");}

struct Public {
    std::array<Hand,size> hand;
    std::array<int,size> rank;
    std::array<Row,2> reach;
    Row field;
    std::vector<Cards> cards;
    std::vector<int> ends;
    double pairs=0;

    // The two river/turn cards are already public. Labelling them as
    // occupied a second time leaves exactly the board out of each range.
    Public(const Betting& s,const Bundle& model,const Board& b,int panel,
           const History& path,Deadline clock){
        ensure(b.size()==5&&s.street==3&&s.live.count()==2&&s.live[s.actor]);
        Deck deck({b[3],b[4]},b);
        ensure(std::popcount(deck.occupied)==5);
        int other=-1;
        for(int i=0;i<9;++i)if(i!=s.actor&&s.live[i])other=i;
        Range beliefs[2];
        auto prefix=public_prefixes(b);
        for(int i=0;i<2;++i){
            if(!beliefs[i].infer(i?other:s.actor,model,deck,path,prefix,panel,clock))throw Timeout{};
            ensure(beliefs[i].combos.size()==size);
        }
        std::array<int,size> order{},strength{};
        for(int i=0;i<size;++i){
            order[i]=i;
            strength[i]=hu::rank7(beliefs[0].combos[i].hand,b);
        }
        std::stable_sort(order.begin(),order.end(),[&](int a,int d){return strength[a]<strength[d];});
        cards.reserve(size);
        for(int i=0;i<size;++i){
            auto& a=beliefs[0].combos[order[i]];
            auto& v=beliefs[1].combos[order[i]];
            ensure(a.bits==v.bits);
            hand[i]=a.hand;
            cards.emplace_back(a.hand,b);
            rank[i]=strength[order[i]];
            if(i&&rank[i-1]!=rank[i])ends.push_back(i);
            reach[0][i]=a.weight;
            reach[1][i]=v.weight;
            field[i]=v.field;
        }
        ends.push_back(size);
        Row denominator=pay(reach[1],{1,1,1});
        pairs=std::inner_product(reach[0].begin(),reach[0].end(),denominator.begin(),0.);
        ensure(pairs>0&&pairs<=1.00000001);
        within(clock);
    }
    int index(Hand h)const {
        for(int i=0;i<size;++i)if(mask(hand[i])==mask(h))return i;
        throw std::invalid_argument("board conflicts with hole cards");
    }
    // Prefix sums over equal-rank groups. Each opposing pair intersecting h
    // must be excluded once, including the pair h itself. Never divide by
    // a reach probability here: these are counterfactual values.
    struct Sum {
        double total=0;
        std::array<double,52> used{};
        void add(Hand h,double w){total+=w;used[h[0]]+=w;used[h[1]]+=w;}
        double disjoint(Hand h)const{return total-used[h[0]]-used[h[1]];}
    };
    Row pay(const Row& weight,const Payout& profit)const {
        Sum all;
        for(int j=0;j<size;++j)all.add(hand[j],weight[j]);
        Row out;
        if(profit[0]==profit[1]&&profit[0]==profit[2]){
            for(int i=0;i<size;++i)out[i]=profit[0]*(all.disjoint(hand[i])+weight[i]);
            return out;
        }
        Sum lower,to;
        int begin=0;
        for(int end:ends){
            for(int j=begin;j<end;++j)to.add(hand[j],weight[j]);
            for(int j=begin;j<end;++j){
                auto h=hand[j];
                double win=lower.disjoint(h),through=to.disjoint(h);
                double tie=through+weight[j]-win,lose=all.disjoint(h)-through;
                out[j]=profit[0]*lose+profit[1]*tie+profit[2]*win;
            }
            lower=to;begin=end;
        }
        return out;
    }
};

struct Node;
struct Edge {
    int key;
    Action move;
    std::unique_ptr<Node> next;
    Payout money{};   // from the original acting seat, relative to folding
    Row fixed{},policy{},regret{},total{};
    Edge(int key,Action move):key(key),move(move){}
};
struct Node {
    int role;
    std::vector<Edge> edges;
    std::bitset<size> no_fold;
    // The tree is complete in private cards. It is restricted in bet
    // sizes and stops raising after the second new bet or raise.
    Node(const Public& pub,const Bundle& model,const Betting& root,int rival,int panel,
         const Betting& s,const Path& path,int raises,Deadline clock,int& nodes):
         role(s.actor==root.actor?0:1){
        ensure(!s.done()&&s.live.count()==2&&(s.actor==root.actor||s.actor==rival));
        ++nodes;
        within(clock);
        Menu m(s,path,panel);
        edges.reserve(6);
        for(int k=0;k<=fold;++k){
            if(!m.ok[k]||(raises>=2&&m.move[k].kind==Kind::Raise))continue;
            auto& e=edges.emplace_back(k,m.move[k]);
            auto after=s;
            auto p=path;
            p.add(s,e.move);
            after.act(s.actor,e.move);
            if(after.done())e.money=outcomes(root,after,rival,panel);
            else e.next=std::make_unique<Node>(pub,model,root,rival,panel,after,p,
                                               raises+(e.move.kind==Kind::Raise),clock,nodes);
        }
        ensure(!edges.empty());
        for(auto& e:edges)e.policy.fill(1./edges.size());
        if(role==0){
            // The exported worker removes a fold when even a split earns
            // chips. Apply the same mask to every hypothetical private hand.
            if(m.ok[fold]&&m.ok[0]&&m.closing){
                ensure(edges[0].key==0&&!edges[0].next);
                for(int i=0;i<size;++i){
                    auto& rank=pub.cards[i].made;
                    auto worst=edges[0].money[rank.tie?1:2]+s.paid[s.actor]-root.paid[s.actor];
                    no_fold[i]=rank.lose==0&&worst>0;
                }
            }
            return;
        }
        // A single latent model-vs-adversary coin for the entire game.
        // Given the fixed model, later moves condition on the same family.
        for(int i=0;i<size;++i){
            if((i&127)==0)within(clock);
            auto x=features(s,path,pub.cards[i],m,panel);
            auto logits=model.likelihood.nets[0].eval(x);
            auto f=predict(logits,m,0),n=predict(logits,m,1);
            double fs=0,ns=0;
            for(auto& e:edges){fs+=f[e.key];ns+=n[e.key];}
            for(auto& e:edges){
                e.fixed[i]=fs>0?f[e.key]/fs:1./edges.size();
                e.total[i]=ns>0?n[e.key]/ns:1./edges.size();
            }
        }
    }
    void mix(const Row& prior){
        for(auto& e:edges){
            if(role==0){
                if(e.next)e.next->mix(prior);
                continue;
            }
            Row posterior;
            for(int i=0;i<size;++i){
                const auto x=prior[i]*e.fixed[i];
                e.fixed[i]=x+(1-prior[i])*e.total[i];
                posterior[i]=e.fixed[i]>0?x/e.fixed[i]:prior[i];
                e.total[i]=0;
            }
            if(e.next)e.next->mix(posterior);
        }
    }
    // Histories with an observed non-menu action form a new root.
    const Node* branch(const History& history,size_t start) const {
        auto ptr=this;
        for(size_t j=start;j<history.size();++j){
            auto& step=history[j];
            auto child=std::find_if(ptr->edges.begin(),ptr->edges.end(),
                [&](const auto& e){return e.move==step.move;});
            if(child==ptr->edges.end()||!child->next)return nullptr;
            ptr=child->next.get();
        }
        return ptr;
    }
    void normalize(bool average){
        Row sum{};
        for(auto& e:edges){
            const Row& w=average?e.total:e.regret;
            for(int i=0;i<size;++i)sum[i]+=w[i];
        }
        const double uniform=1./edges.size();
        for(auto& e:edges){
            const Row& w=average?e.total:e.regret;
            for(int i=0;i<size;++i)e.policy[i]=sum[i]>1e-18?w[i]/sum[i]:uniform;
            if(average&&e.next)e.next->normalize(true);
        }
        if(no_fold.any()){
            ensure(edges.back().key==fold&&edges.front().key==0);
            for(int i=0;i<size;++i)if(no_fold[i]){
                edges.back().policy[i]=0;
                double total=0;
                for(auto& e:edges)total+=e.policy[i];
                if(total>1e-10){
                    for(auto& e:edges)e.policy[i]/=total;
                }else for(auto& e:edges)e.policy[i]=e.key==0;
            }
        }
    }
};
} // namespace wpk2::river
