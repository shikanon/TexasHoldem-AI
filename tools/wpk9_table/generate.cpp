// This executable is offline training code only. The decision worker links
// neither the simulator nor a dealer. A training row sees one private hand.
#include "wpk9_table/context.hpp"
#include "wpk9_v2/simulation.hpp"
#include <filesystem>
#include <iostream>
namespace fs=std::filesystem;
namespace {
using namespace wpk2;
using namespace wpk2::sim;
using namespace wpk2::table;

// Same starting hands, fresh board and new per-seat action stream. These
// chance draws do not perturb the public episode that creates future rows.
void redraw(Deal& d,const Deal& original,Stream& rng){
    d.hole=original.hole;
    std::bitset<52> dead;
    for(auto h:d.hole)for(int c:h)dead[c]=true;
    std::array<int,34> free{};
    int n=0;
    for(int c=0;c<52;++c)if(!dead[c])free[n++]=c;
    if(n!=34)throw std::logic_error("overlapping hands");
    for(int i=0;i<5;++i)std::swap(free[i],free[i+rng.index(n-i)]);
    for(int j=1;j<=3;++j)d.board[j].assign(free.begin(),free.begin()+2+j);
    d.cache={};d.random=rng.next();
    for(int i=0;i<9;++i)d.rank[i]=hu::rank7(d.hole[i],d.board[3]);
}
void label(table::Row& row,Deal& deal,const Betting& root,const Trace& before,const Roster& roster,
           const Menu& menu,float share){
    int hero=root.actor;
    for(int k=0;k<actions;++k)if(menu.ok[k]){
        auto s=root;auto trace=before;
        trace.act(s,menu.move[k]);
        bool responded=false;
        while(!s.done()&&s.live[hero]){
            auto a=decide(deal,s,trace,roster,0);
            if(!s.street&&s.actor!=hero&&a.kind==Kind::Raise)responded=true;
            trace.act(s,a);
        }
        int net=!s.live[hero]?-s.paid[hero]:settle(s,s.button(),6,rules(0),deal.rank).net[hero];
        float gain=(net+root.paid[hero])/menu.scale;
        row.mask[k]=1;
        row.gain[k]+=share*gain;
        row.down[k]+=share*std::max(0.f,-gain);
        row.steal[k]+=share*float(!s.street&&s.live[hero]&&s.live.count()==1);
        row.pressure[k]+=share*responded;
    }
}

int run(int argc,char** argv){
    if(argc<9)throw std::invalid_argument("OUTPUT SEED SHARD SESSIONS HANDS BUNDLE STUDENT OTHERS...");
    fs::path output=argv[1];
    if(fs::exists(output))throw std::invalid_argument("existing output");
    const auto seed=std::stoull(argv[2]);
    const int shard=std::stoi(argv[3]),sessions=std::stoi(argv[4]),hands=std::stoi(argv[5]);
    if(seed==0||shard<0||sessions<1||hands<2||hands>1000)throw std::invalid_argument("bad sizes");
    look::Bundle base(argv[6]);
    Model student(argv[7]);
    Player follow;
    follow.style=3;follow.model=&student;follow.temp=student.tuning.temperature;
    std::vector<Model> opponents;
    for(int i=8;i<argc;++i)opponents.emplace_back(argv[i]);
    const auto file=output.string()+".tmp";
    std::ofstream f(file,std::ios::binary);
    f.exceptions(std::ios::badbit|std::ios::failbit);
    int rows=0,swaps=0,cold=0,facing=0,paths=0;
    const uint64_t start=mix((seed<<32)+shard);
    for(int episode=0;episode<sessions;++episode){
        uint64_t index=mix(start^mix(episode+478219));
        Stream rng{index},sample{mix(index^53731)},alternative{mix(index^2344567)};
        const int button=rng.index(9),mode=rng.index(8);
        const double share=std::array{.04,.16,.21,.36,.52,.67,.78,.94}[mode];
        const int flavor=rng.index(7);
        auto player=[&](){
            auto a=random_player(rng,opponents,share);
            if(a.style==0){
                switch(flavor){
                    case 0:a.loose-=.09f;a.stick*=.76f;break;
                    case 1:a.loose+=.10f;a.aggression*=.50f;a.stick+=.21f;break;
                    case 2:a.size+=.25f;a.aggression=.91f;a.bluff+=.12f;break;
                    default:break;
                }
            }
            return a;
        };
        Roster roster;
        Counters previous{};
        Chips stack{},initial{};
        int typical=std::array{180,360,600,600,600,600,600,1200}[rng.index(8)];
        for(int i=0;i<9;++i){
            roster[i]=player();
            initial[i]=rng.index(6)?typical:48+rng.index(1153);
        }
        stack=initial;
        for(int step=0;step<hands;++step){
            const int btn=(step+button)%9;
            for(int i=0;i<9;++i){
                if(step&&rng.unit()<.0045){roster[i]=player();++swaps;}
                int pos=position(i,btn);
                if(stack[i]<3+(pos==7?3:pos==8?6:0))stack[i]=initial[i];
            }
            Betting s({stack,Seats(511),btn,3,6,3});
            Deal deal(rng.next()),second(1);
            redraw(second,deal,alternative);
            Counters now{};
            Trace tr;
            // Three uniformly selected positions per hand without replacement.
            std::bitset<9> keep;
            while(keep.count()<3)keep[sample.index(9)]=true;
            while(!s.done()){
                int a=s.actor;
                const auto& p=tr.path.st[s.street];
                Menu menu(s,tr.path,0);
                if(keep[a]&&eligible(s,tr.path,menu)){
                    auto others=roster;
                    others[a]=follow;
                    bool hidden=sample.unit()<.17;
                    table::Row r{};
                    Advice mentor(base.value,s,tr.path,deal.hole[a],{},0);
                    r.input=context(s,tr.path,deal.cards(s),menu,previous,hidden);
                    r.base=mentor.prob;
                    label(r,deal,s,tr,others,menu,.5f);
                    label(r,second,s,tr,others,menu,.5f);
                    r.info={float(episode),float(step),float(position(a,btn)),float(s.live.count()),
                            float(p.raises),float(s.pot),float(menu.call),menu.scale,float(hidden),
                            float(mode),float(flavor),float(p.flats)};
                    f.write(reinterpret_cast<const char*>(&r),sizeof(r));
                    ++rows;
                    cold+=hidden;
                    facing+=bool(p.raises);
                    for(float m:r.mask)paths+=2*int(m);
                }
                auto act=decide(deal,s,tr,roster,0);
                const bool raise=act.kind==Kind::Raise;
                now[a].record(s.street,!tr.per_seat[a],!p.raises&&!p.flats,p.raises,
                      !menu.call,raise,raise||act.kind==Kind::Call,act.kind==Kind::Fold,
                      raise?double(act.to-menu.price)/menu.pot:0.);
                tr.act(s,act);
            }
            auto net=settle(s,s.button(),6,rules(0),deal.rank);
            stack=net.next_stack;
            for(int i=0;i<9;++i)previous[i].commit(now[i]);
        }
    }
    f.close();
    fs::rename(file,output);
    std::cout<<"{\"shard\":"<<shard<<",\"sessions\":"<<sessions<<",\"hands\":"<<sessions*hands
        <<",\"rows\":"<<rows<<",\"swaps\":"<<swaps<<",\"cold\":"<<cold<<",\"raised\":"<<facing
        <<",\"continuations\":"<<paths<<"}\n";
    return 0;
}
}
int main(int argc,char** argv)try{return run(argc,argv);}
catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
