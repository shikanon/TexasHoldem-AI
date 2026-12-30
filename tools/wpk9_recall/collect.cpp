// Synthetic play only. No examiner IDs, real observations or private cards
// are part of the learning rows. Each seat is scored before the hand is read.
#include "wpk9_recall/retention.hpp"
#include "wpk9_v2/simulation.hpp"
#include <filesystem>
#include <iostream>
#include <memory>
namespace {
using namespace wpk2;
using namespace wpk2::sim;
using namespace wpk2::recall;

struct Sample {
    Memory state{};
    fusion::Trace medium{.976};
    void append(const Counter& record,int h,int group,int offset,int ep,std::ostream& out){
        if(h>=10){
            std::array<float,64> row{};
            const auto f=recall::features(state);
            std::copy(f.begin(),f.end(),row.begin());
            auto o=parts(record);
            const auto p=likelihoods(state,record);
            auto base=state.weights();
            for(int k=0;k<2;++k){
                double q=0;
                for(int j=0;j<3;++j){
                    row[48+3*k+j]=std::log(p[k][j]);
                    q+=base[j]*p[k][j];
                }
                row[54+k]=std::log(medium.evidence.predict(o[k]));
                row[56+k]=std::log(q);
            }
            double joint=0;
            for(int j=0;j<3;++j)joint+=base[j]*state.traces[j].evidence.predict(Observation(record));
            row[58]=std::log(joint);
            row[59]=h;
            row[60]=group;
            row[61]=offset;
            row[62]=ep;
            row[63]=state.age();
            for(float v:row)require(std::isfinite(v));
            out.write(reinterpret_cast<const char*>(row.data()),sizeof(row));
        }
        medium.update(record,Observation(record));
        state.commit(record);
    }
};
Player type(double t){
    Player p;
    p.loose=-.17+.54*t;p.aggression=.28+.7*t;p.stick=.61+.83*t;
    p.bluff=.012+.31*t;p.size=.45+.98*t;
    return p;
}
void episode(Stream& rng,const std::vector<Model>& models,int ep,int n,bool test,std::ostream& out){
    const int start=rng.index(9),seat=rng.index(9);
    const std::array<int,2> focal{seat,(seat+1+rng.index(8))%9};
    const double share=.11+.71*rng.unit();
    auto draw=[&](){
        auto p=random_player(rng,models,share);
        if(p.style==3)p.model=&models[rng.index(int(models.size()))];
        return p;
    };
    Roster players;
    for(auto& a:players)a=draw();
    std::array<Player,2> next{};
    std::array<int,2> style{},begin{},direction{};
    for(int j=0;j<2;++j){
        // Stable, replacement, abrupt switch, gradual switch, return.
        style[j]=std::max(0,(2*ep+j)%8-3);
        begin[j]=int(.20*n)+rng.index(int(.35*n));
        direction[j]=rng.index(2);
        next[j]=draw();
    }
    const int opening=std::array{150,360,600,600,600,900,1500}[rng.index(7)];
    const int span=test?56:36;
    auto evidence=std::make_unique<std::array<Sample,2>>();
    Chips balance{};balance.fill(opening);
    for(int h=0;h<n;++h){
        const int btn=(start+h)%9;
        for(int k=0;k<9;++k){
            const int due=3+(k==(btn+1)%9?3:k==(btn+2)%9?6:0);
            if(balance[k]<due)balance[k]=opening;
            if(k!=focal[0]&&k!=focal[1]&&rng.unit()<.004)players[k]=draw();
        }
        int offset[2]{};
        for(int j=0;j<2;++j){
            const int k=focal[j],mode=style[j],since=h-begin[j];
            offset[j]=since;
            if(mode==1&&since==0)players[k]=next[j];
            if(mode>=2){
                double rate=mode==3?std::clamp((since+1.)/span,0.,1.):double(since>=0);
                if(mode==4&&since>=n/4){rate=0;offset[j]-=n/4;}
                const double mix=direction[j]?1-rate:rate;
                players[k]=type(test?.07+.86*mix:mix);
            }
        }
        Betting s(Start{balance,Seats(511),btn,3,6,3});
        Deal d(rng.next());
        sim::Trace path{};
        std::array<Counter,2> now{};
        while(!s.done()){
            auto a=decide(d,s,path,players,0);
            for(int j=0;j<2;++j)if(s.actor==focal[j]){
                const int c=s.call();
                const auto& st=path.path.st[s.street];
                bool r=a.kind==Kind::Raise;
                now[j].record(s.street,!path.per_seat[s.actor],!st.raises&&!st.flats,
                    st.raises,!c,r,r||a.kind==Kind::Call,a.kind==Kind::Fold,
                    r?double(a.to-s.bet[s.actor]-c)/(s.pot+c):0);
            }
            path.act(s,a);
        }
        balance=settle(s,btn,6,rules(0),d.rank).next_stack;
        for(int j=0;j<2;++j)(*evidence)[j].append(now[j],h,style[j],offset[j],ep,out);
    }
}
}
int main(int argc,char** argv)try{
    require(argc>=9);
    std::filesystem::path dir(argv[1]);
    const int seed=std::stoi(argv[2]),chunks=std::stoi(argv[3]),ep=std::stoi(argv[4]);
    const int n=std::stoi(argv[5]),test=std::stoi(argv[6]);
    require(seed>0&&chunks>0&&chunks<=64&&ep%8==0&&ep>=8&&ep<=1024&&
        n>=50&&n<=1600&&(test==0||test==1));
    std::vector<Model> models;
    for(int k=7;k<argc;++k)models.emplace_back(argv[k]);
    require(std::filesystem::create_directory(dir));
    for(int k=0;k<chunks;++k){
        std::ofstream f(dir/("part-"+std::to_string(k)+".bin"),std::ios::binary);
        f.exceptions(std::ios::badbit|std::ios::failbit);
        for(int block=0;block<ep;++block){
            Stream r{mix((uint64_t(seed)<<32)+4096*k+block)};
            episode(r,models,block,n,test,f);
        }
        f.close();
        std::cout<<"public-only "<<k+1<<"/"<<chunks<<std::endl;
    }
}catch(const std::exception& e){std::cerr<<e.what()<<std::endl;return 1;}
