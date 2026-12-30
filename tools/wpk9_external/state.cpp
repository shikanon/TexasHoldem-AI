#include "abstraction.hpp"
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>
namespace py=pybind11;
using namespace independent;
namespace {
struct Cards {
    std::array<Hand,9> hands{};
    std::array<std::array<int,9>,4> memo{};
    Board board;
    const Bins& pre;
    bool wide;
    Cards(std::mt19937_64& gen,const Bins& bins,bool wide):pre(bins),wide(wide) {
        std::array<int,52> deck;
        std::iota(deck.begin(),deck.end(),0);
        std::shuffle(deck.begin(),deck.end(),gen);
        for(int i=0;i<9;++i)hands[i]={deck[2*i],deck[2*i+1]};
        board.assign(deck.begin()+18,deck.begin()+23);
        for(auto& row:memo)row.fill(-1);
    }
    int strength(int actor,int street) {
        int& cached=memo[street][actor];
        if(cached<0)cached=bucket(hands[actor],{board.begin(),board.begin()+(street?street+2:0)},pre,wide);
        return cached;
    }
};
Start start() {
    Start s{{},{},8,3,6,3};
    s.stack.fill(600);
    s.dealt.set();
    return s;
}
struct Node {
    std::shared_ptr<Cards> cards;
    Betting b;
    int raises=0;
    int key(int actor) const {
        check(actor==b.actor&&!b.done(),"wrong actor");
        return info(b,raises,cards->strength(actor,b.street),cards->wide);
    }
    Node child(int code) const {
        Node result=*this;
        auto allowed=options(b,raises,cards->wide);
        check(std::find(allowed.begin(),allowed.end(),code)!=allowed.end(),"illegal move");
        advance(result.b,result.raises,action(b,code,cards->wide));
        return result;
    }
    int payoff(int i) const {
        check(b.done()&&i>=0&&i<9,"bad terminal player");
        if(!b.live[i])return -b.paid[i];
        Chips scores{};
        if(b.live.count()>1){
            for(int j=0;j<9;++j)if(b.live[j])scores[j]=hu::rank7(cards->hands[j],cards->board);
        }
        return settle(b,8,6,fees,scores).net[i];
    }
};
struct Dealer {
    std::mt19937_64 gen;
    Bins bins;
    bool wide;
    Dealer(std::uint64_t seed,bool wide):gen(seed),bins(preflop(wide)),wide(wide){}
    Node deal(){return Node{std::make_shared<Cards>(gen,bins,wide),Betting(start()),0};}
};
}
PYBIND11_MODULE(independent9,m){
    py::class_<Dealer>(m,"Dealer").def(py::init<std::uint64_t,bool>())
        .def("new_initial_state",&Dealer::deal,py::keep_alive<0,1>())
        .def_readonly("bins",&Dealer::bins);
    py::class_<Node>(m,"Node")
        .def("is_terminal",[](const Node& n){return n.b.done();})
        .def("is_chance_node",[](const Node&){return false;})
        .def("current_player",[](const Node& n){return n.b.actor;})
        .def("legal_actions",[](const Node& n){return options(n.b,n.raises,n.cards->wide);})
        .def("information_state_string",[](const Node& n,int seat){return std::to_string(n.key(seat));})
        .def("child",&Node::child,py::keep_alive<0,1>())
        .def("player_return",&Node::payoff);
}
