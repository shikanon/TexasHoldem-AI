// Diagnostic only. Measure prequential event probabilities with the
// unmodified observer. Input contains public moves, seat continuity flags
// and a transient table index, with no cards, identities, or outcomes.
#include "wpk9_fusion/memory.hpp"
#include "multi/betting.hpp"
#include <array>
#include <cmath>
#include <iostream>
#include <iomanip>
#include <sstream>
#include <memory>
#include <stdexcept>

namespace {
using namespace multi;
using hu::Kind;
using wpk2::history::Counter;
using wpk2::drift::Observation;
using wpk2::fusion::Memory;
using wpk2::fusion::Trace;
using Cells=std::array<Counter,9>;
void test(bool x){if(!x)throw std::invalid_argument("invalid observation line");}

Cells parse(std::istream& in, int shift){
    Start init{{},Seats(511),8,0,0,0};
    test(bool(in>>init.small>>init.big));
    for(auto& x:init.stack)test(bool(in>>x));
    Betting b(init);
    Cells logs{};
    bool raised=false,limp=false;
    int street=0,n=0;
    while(!(in>>std::ws).eof()){
        int i,amount;
        test(bool(in>>i>>amount)&&n<=2048);
        if(i==-1&&amount==0){
            ++street;
            test(street<=3&&(b.done()?b.live.count()>=2:b.street==street));
            continue;
        }
        test(!b.done()&&b.actor==i&&i>=0&&i<9&&street==b.street&&amount>=-1);
        const int c=b.call();
        auto kind=amount<0?Kind::Fold:amount?Kind::Raise:c?Kind::Call:Kind::Check;
        const double fraction=amount>0?double(amount-c-b.bet[i])/(b.pot+c):0;
        auto& seat=logs[(i+shift)%9];
        seat.record(bool(street),!seat.xy[0],!limp&&!raised,raised,!c,amount>0,
            amount>0||kind==Kind::Call,amount<0,fraction);
        b.act(i,{kind,std::max(0,amount)});
        raised|=amount>0;
        limp|=kind==Kind::Call;
        ++n;
    }
    test(n&&b.done()&&(b.live.count()<2||street==3));
    return logs;
}
double loss(double p){
    test(std::isfinite(p)&&p>0&&p<=1.+1.e-8);
    return -std::log(std::min(1.,p));
}
double forecast(const Memory& state,const Observation& obs){
    const auto w=state.weights();
    double p=0;
    for(int i=0;i<3;++i)p+=w[i]*state.traces[i].evidence.predict(obs);
    return p;
}
struct Seat {
    Memory history{};
    Trace medium{.976};
    int n=0;
    void commit(const Counter& entry){
        history.commit(entry);
        medium.update(entry,Observation(entry));
        ++n;
    }
};
using Table=std::array<Seat,9>;
struct Totals {
    // Score one hand per seat using two targets: first preflop decision,
    // and joint public evidence including conditional postflop sizes.
    int count=0;
    double trust=0;
    std::array<std::array<double,5>,2> sums{};
    void add(const Table& table,const Observation& population,int seat,Observation ob){
        auto& self=table[seat];
        int m=0;
        double shift[2]={};
        Observation pre;
        pre.x[0]=ob.x[0];
        for(int i=0;i<9;++i)if(i!=seat&&table[i].n==self.n){
            shift[0]+=loss(forecast(table[i].history,pre));
            shift[1]+=loss(forecast(table[i].history,ob));
            ++m;
        }
        if(!m)return;
        ++count;
        trust+=self.history.trust();
        for(int i=0;i<2;++i){
            auto& y=sums[i];
            const auto& target=i?ob:pre;
            y[0]+=loss(forecast(self.history,target));
            y[1]+=shift[i]/m;
            y[2]+=loss(Observation{}.predict(target));
            y[3]+=loss(self.medium.evidence.predict(target));
            y[4]+=loss(population.predict(target));
        }
    }
};
struct Group {
    int id=-1,ok=0,bad=0,elig=0;
    std::array<Totals,2> bins{};
    void emit(){
        if(id<0)return;
        std::cout<<id<<' '<<ok<<' '<<bad<<' '<<elig;
        for(auto& x:bins){
            std::cout<<' '<<x.count<<' '<<x.trust;
            for(auto& row:x.sums)for(auto v:row)std::cout<<' '<<v;
        }
        std::cout<<'\n';
    }
};
}
int main()try{
    std::ios::sync_with_stdio(false);
    std::cout<<std::setprecision(17);
    auto table=std::make_unique<Table>();
    Group group;
    Observation population;
    bool frozen=false,reset=true;
    std::string line;
    while(std::getline(std::cin,line)){
        std::istringstream in(line);
        int index,fit,mask,sb;
        test(bool(in>>index>>fit>>mask>>sb));
        test((fit==0||fit==1)&&(!fit||!frozen)&&mask>=0&&mask<512&&sb>=0&&sb<9);
        if(!fit)frozen=true;
        if(index!=group.id){
            test(index==group.id+1&&mask==0);
            group.emit();
            group=Group{};
            group.id=index;
            reset=true;
        }
        Cells counts;
        try{counts=parse(in,sb);}
        catch(const std::exception&){++group.bad;reset=true;continue;}
        ++group.ok;
        if(fit){
            for(auto& seat:counts)population.add(Observation(seat));
            continue;
        }
        for(int i=0;i<9;++i)if(reset||!(mask&(1<<i)))(*table)[i]=Seat{};
        reset=false;
        for(int i=0;i<9;++i){
            const int n=(*table)[i].n;
            if(n>=10&&counts[i].xy[0]){
                ++group.elig;
                group.bins[n>=25].add(*table,population,i,Observation(counts[i]));
            }
        }
        // Commit only after all nine forecasts are scored. A permutation
        // control must not see the current hand even in an adjacent seat.
        for(int i=0;i<9;++i)(*table)[i].commit(counts[i]);
    }
    group.emit();
    return 0;
}catch(const std::exception&){std::cerr<<"invalid study stream\n";return 1;}
