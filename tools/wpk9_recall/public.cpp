// Compare the old and new clocks without cards, names or hand outcomes.
// Only day-level aggregates leave this process.
#include "wpk9_recall/retention.hpp"
#include "multi/betting.hpp"
#include <iomanip>
#include <iostream>
#include <memory>
#include <sstream>
#include <nlohmann/json.hpp>

namespace {
using namespace multi;
using namespace wpk2::recall;
using Json=nlohmann::ordered_json;
using hu::Kind;
using Cells=std::array<Counter,9>;
Cells replay(std::istream& line,int sb){
    Start start{{},Seats(511),8,0,0,0};
    require(bool(line>>start.small>>start.big));
    for(auto& k:start.stack)require(bool(line>>k));
    Betting b(start);
    Cells records{};
    bool limp=false,raise=false;
    int n=0,street=0;
    while(!(line>>std::ws).eof()){
        int i,to;
        require(bool(line>>i>>to)&&n<2048);
        if(i==-1&&to==0){
            ++street;
            require(street<=3&&(b.done()?b.live.count()>=2:b.street==street));
            continue;
        }
        require(!b.done()&&i==b.actor&&b.street==street&&to>=-1);
        const int price=b.call();
        auto move=to<0?Kind::Fold:to?Kind::Raise:price?Kind::Call:Kind::Check;
        const double fraction=to>0?double(to-price-b.bet[i])/(b.pot+price):0;
        auto& a=records[(sb+i)%9];
        a.record(street,!a.xy[0],!limp&&!raise,raise,!price,to>0,to>0||move==Kind::Call,to<0,fraction);
        b.act(i,{move,std::max(0,to)});
        limp|=move==Kind::Call;raise|=to>0;
        ++n;
    }
    require(n&&b.done()&&(street==3||b.live.count()<2));
    return records;
}
struct Seat{
    Memory history{};
    wpk2::fusion::Trace fixed{.976};
    int n=0;
    void commit(const Counter& r){
        fixed.update(r,Observation(r));
        history.commit(r);
        ++n;
    }
};
using Table=std::array<Seat,9>;
double cost(double x){
    require(x>0&&x<=1.0000001);
    return -std::log(std::min(1.,x));
}
struct Sums {
    int n=0;
    // Each entry stores the first action and joint log losses.
    std::array<double,2> original{},medium{},learned{},permuted{};
    std::array<double,6> clocks{};
    void add(const Table& table,const std::array<Weights,9>& gates,int seat,const Counter& label){
        const auto& self=table[seat];
        auto obs=parts(label);
        double control[2]{};
        int matches=0;
        for(int i=0;i<9;++i){
            if(table[i].n!=self.n)continue;
            const auto p=likelihoods(table[i].history,label);
            double est[2]{};
            for(int k=0;k<2;++k){
                for(int j=0;j<3;++j)est[k]+=gates[i][k][j]*p[k][j];
            }
            if(i!=seat){
                control[0]+=cost(est[0]);control[1]+=cost(est[0])+cost(est[1]);
                ++matches;
            }
        }
        if(!matches)return;
        ++n;
        for(int h=0;h<2;++h)permuted[h]+=control[h]/matches;
        const auto a=self.history.weights();
        const auto p=likelihoods(self.history,label);
        double oldPre=0,joint=0;
        for(int j=0;j<3;++j){
            oldPre+=a[j]*p[0][j];
            joint+=a[j]*self.history.traces[j].evidence.predict(Observation(label));
        }
        original[0]+=cost(oldPre);
        original[1]+=cost(joint);
        medium[0]+=cost(self.fixed.evidence.predict(obs[0]));
        medium[1]+=cost(self.fixed.evidence.predict(Observation(label)));
        for(int h=0;h<2;++h){
            double total=0;
            for(int j=0;j<3;++j){
                total+=gates[seat][h][j]*p[h][j];
                clocks[h*3+j]+=gates[seat][h][j];
            }
            if(!h)learned[0]+=cost(total);
            learned[1]+=cost(total);
        }
    }
    Json value()const{
        return {{"n",n},{"original",original},{"learned",learned},{"medium",medium},
            {"permuted",permuted},{"weights",clocks}};
    }
};
struct Day{
    int group=-1,ok=0,bad=0,eligible=0;
    Sums early,late;
    void emit()const{
        if(group>=0)std::cout<<Json{{"group",group},{"ok",ok},{"rejected",bad},{"eligible",eligible},
            {"early",early.value()},{"late",late.value()}}.dump()<<'\n';
    }
};
}
int main(int argc,char** argv)try{
    require(argc==2);
    Gate gate(argv[1]);
    std::ios::sync_with_stdio(false);
    auto seats=std::make_unique<Table>();
    Day batch;
    bool reset=true;
    for(std::string input;std::getline(std::cin,input);){
        require(input.size()<131072);
        std::istringstream f(input);
        int group,mask,sb;
        require(bool(f>>group>>mask>>sb)&&group>=0&&mask>=0&&mask<=511&&sb>=0&&sb<9);
        if(group!=batch.group){
            require(group==batch.group+1&&!mask);
            batch.emit();
            batch=Day{};
            batch.group=group;
            reset=true;
        }
        Cells cells;
        try{cells=replay(f,sb);}
        catch(const std::exception&){++batch.bad;reset=true;continue;}
        ++batch.ok;
        std::array<Weights,9> gates{};
        for(int i=0;i<9;++i){
            if(reset||!(mask&(1<<i)))(*seats)[i]=Seat{};
            const Seat& s=(*seats)[i];
            if(s.n>=10)gates[i]=gate(features(s.history));
        }
        reset=false;
        for(int i=0;i<9;++i){
            int n=(*seats)[i].n;
            if(n>=10&&cells[i].xy[0]){
                ++batch.eligible;
                (n>=25?batch.late:batch.early).add(*seats,gates,i,cells[i]);
            }
        }
        for(int i=0;i<9;++i)(*seats)[i].commit(cells[i]);
    }
    batch.emit();
}catch(const std::exception&){std::cerr<<"invalid public history\n";return 1;}
