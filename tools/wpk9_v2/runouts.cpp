// Post-mortem only. Never linked into a decision engine. For a hand with
// no betting left, condition on the nine original hands (including mucked
// cards), board already dealt and actual betting. Exhaust the unordered
// public completions and integrate the hero's share including odd chips.
#include "wpk9_v2/state.hpp"
#include "hu/decision.hpp"
#include <iostream>
#include <numeric>
#include <bitset>
#include <cmath>

namespace {
using namespace wpk2;
using hu::Json;
void check(bool ok,const char* message){
    if(!ok)throw std::logic_error(message);
}
struct Layer {
    int rival,amount;
};
struct Closed {
    int seat,order,paid;
    std::array<Hand,9> hole;
    std::array<int,9> position{};
    std::array<int,9> live{};
    int n=0;
    std::vector<Layer> pots;
    Board board,deck;
    int64_t total=0,runouts=0;
    int worst=0,best=0;
    bool slow=false;
    Closed(const Betting& s,int hero,const std::string& pack,const Settlement& actual,
           int exposed,bool verify)
        :seat(hero),order((hero+8-s.button())%9),paid(s.paid[hero]),slow(verify){
        std::bitset<52> used;
        check(pack.size()==46,"expected eighteen hole cards and five public cards");
        for(int i=0;i<9;++i){
            const auto h=hu::parse_cards(pack.substr(4*i,4));
            check(h.size()==2,"bad deal");
            hole[i]={h[0],h[1]};
            for(auto v:h)used.set(v);
            position[i]=(i+8-s.button())%9;
            if(i!=hero&&s.live[i])live[n++]=i;
        }
        check(used.count()==18,"repeated private cards");
        board=hu::parse_cards(pack.substr(36));
        auto all=used;
        for(int v:board)all.set(v);
        check(all.count()==23,"repeated board or private card");
        for(int k=0;k<exposed;++k)used.set(board[k]);
        for(int v=0;v<52;++v)if(!used[v])deck.push_back(v);
        // Gross sizes, charges and eligibility are invariant to public cards.
        for(const auto& p:actual.pots)if(p.eligible[seat]){
            auto rivals=p.eligible;
            rivals.reset(seat);
            pots.push_back({int(rivals.to_ulong()),p.gross-p.fee});
        }
        check(!pots.empty(),"live seat has no pot");
        worst=best=actual.net[seat];
    }
    int net(const Chips& scores)const{
        const int rank=scores[seat];
        int better=0,tied=0,earlier=0;
        for(int i=0;i<n;++i){
            int a=live[i];
            if(scores[a]>rank)better|=1<<a;
            else if(scores[a]==rank){
                tied|=1<<a;
                if(position[a]<order)earlier|=1<<a;
            }
        }
        int result=-paid;
        for(auto p:pots){
            if(p.rival&better)continue;
            int count=1+std::popcount(unsigned(p.rival&tied));
            int before=std::popcount(unsigned(p.rival&earlier));
            result+=p.amount/count+int(before<p.amount%count);
        }
        return result;
    }
    void visit(const Betting& s,Fees fee){
        Chips ranks{};
        ranks[seat]=hu::rank7(hole[seat],board);
        for(int j=0;j<n;++j){
            int a=live[j];
            ranks[a]=hu::rank7(hole[a],board);
        }
        const int v=net(ranks);
        if(slow)check(v==settle(s,s.button(),6,fee,ranks).net[seat],"pot shortcut differs from settlement");
        total+=v;++runouts;
        worst=std::min(worst,v);best=std::max(best,v);
    }
    template<int Need> void enumerate(const Betting& s,Fees f,int k=0){
        if constexpr(Need==0)visit(s,f);
        else for(int i=k;i<=int(deck.size())-Need;++i){
            board[5-Need]=deck[i];enumerate<Need-1>(s,f,i+1);
        }
    }
};
Json evaluate(const Json& in,bool verify) {
    // Each entry represents a revealed showdown for this player.
    const int room=in.at(0),seat=in.at(1),button=in.at(2);
    auto fee=rules(room);
    check(seat>=0&&seat<9,"bad seat");
    Start init{{},{},button,3,6,room<3?3:6};
    init.dealt.set();
    check(in.at(3).size()==9,"nine seats required");
    init.stack=in.at(3).get<Chips>();
    Betting s(init);
    for(const auto& a:in.at(4)){
        check(!s.done()&&a.at(0)==s.actor,"wrong actor");
        s.act(s.actor,hu::parse_action(a.at(1).get<std::string>()));
    }
    check(s.done()&&s.live.count()>1&&s.live[seat],"expected terminal showdown");
    if(s.street==3)return nullptr;
    check(s.street>=0&&s.street<3,"bad street");
    const auto pack=in.at(5).get<std::string>();
    check(pack.size()==46,"bad deck");
    const auto actualBoard=hu::parse_cards(pack.substr(36));
    Chips ranks{};
    for(int i=0;i<9;++i)if(s.live[i]){
        const auto h=hu::parse_cards(pack.substr(4*i,4));
        check(h.size()==2,"bad hand");
        ranks[i]=hu::rank7({h[0],h[1]},actualBoard);
    }
    const auto actual=settle(s,button,6,fee,ranks);
    check(in.at(6)==actual.net[seat]&&in.at(7)==actual.fee,"unmatched showdown");
    const int seen=s.street?s.street+2:0;
    Closed c(s,seat,pack,actual,seen,verify);
    check(c.net(ranks)==actual.net[seat],"unexpected live award");
    if(s.street==0)c.enumerate<5>(s,fee);
    if(s.street==1)c.enumerate<2>(s,fee);
    if(s.street==2)c.enumerate<1>(s,fee);
    check(c.runouts==std::array<int,3>{278256,465,30}[s.street],"bad runout count");
    check(c.total>=c.runouts*c.worst&&c.total<=c.runouts*c.best,"invalid expectation");
    return Json::array({s.street,c.runouts,c.total,actual.net[seat],c.worst,c.best});
}
} // namespace

int main(int argc,char** argv)try{
    const bool verify=argc==2&&std::string_view(argv[1])=="--slow-check";
    check(argc==1||verify,"unexpected arguments");
    for(std::string line;std::getline(std::cin,line);){
        const auto input=Json::parse(line);
        check(input.is_array(),"expected array");
        Json out=Json::array();
        for(const auto& row:input)out.push_back(evaluate(row,verify));
        std::cout<<out.dump()<<std::endl;
    }
}catch(const std::exception& e){
    std::cerr<<e.what()<<"\n";
    return 1;
}
