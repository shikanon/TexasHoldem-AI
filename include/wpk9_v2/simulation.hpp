#pragma once
// Training and regression only. The deployed decision service is not linked
// against this file. One stream for chance, addressed independent draws for
// players, and a third stream for choosing which training rows to inspect.
#include "wpk9_v2/policy.hpp"
#include "multi/blueprint_policy.hpp"
#include <numeric>
#include <random>
#include <optional>

namespace wpk2::sim {
inline uint64_t mix(uint64_t z) {
    z=(z^(z>>30))*0xbf58476d1ce4e5b9ULL;
    z=(z^(z>>27))*0x94d049bb133111ebULL;
    return z^(z>>31);
}
struct Stream {
    uint64_t x;
    uint64_t next(){return mix(x+=0x9e3779b97f4a7c15ULL);}
    double unit(){return double(next()>>11)*0x1p-53;}
    int index(int n){
        auto high=uint64_t(n),v=next();
        while(v<(-high)%high)v=next();
        return int(v%high);
    }
};
struct Trace {
    Path path;
    std::array<int,9> per_seat{};
    void act(Betting& s,Action a){
        path.add(s,a);
        if(++per_seat[s.actor]>2048)throw std::logic_error("too many moves");
        int street=s.street;
        s.act(s.actor,a);
        if(s.street!=street)per_seat.fill(0);
    }
};
struct Deal {
    std::array<Hand,9> hole{};
    std::array<Board,4> board;
    std::array<std::array<std::optional<Cards>,9>,4> cache;
    Chips rank{};
    uint64_t random;
    explicit Deal(uint64_t seed) {
        Stream rng{seed};
        std::array<int,52> deck;
        std::iota(deck.begin(),deck.end(),0);
        for(int i=0;i<23;++i)std::swap(deck[i],deck[i+rng.index(52-i)]);
        for(int st=1;st<=3;++st)board[st].assign(deck.begin()+18,deck.begin()+20+st);
        for(int i=0;i<9;++i){
            hole[i]={deck[2*i],deck[2*i+1]};
            rank[i]=hu::rank7(hole[i],board[3]);
        }
        random=rng.next();
    }
    const Cards& cards(const Betting& s) {
        auto& v=cache[s.street][s.actor];
        if(!v)v.emplace(hole[s.actor],board[s.street]);
        return *v;
    }
    double draw(const Betting& s,const Trace& tr)const{
        auto k=uint64_t(4*s.actor+s.street)*4096+tr.per_seat[s.actor];
        return double(mix(random+k)>>11)*0x1p-53;
    }
};
struct Player {
    // Distinct from the held-out JS rule engine. These agents only synthesize
    // training trajectories. Every action is a function of a single view.
    int style=0; // 0 varied, 1 old blueprint, 2 old prior, 3 value network
    float loose=0,aggression=.55f,stick=1,bluff=.12f,size=.65f;
    const Model* model=nullptr;
    float temp=.015f;
    Action decide(const Betting& s,const Path& p,int room,Hand h,const Board& board,
                  const Cards* v,double u)const{
        if(style==1||style==2){
            double strength=s.street?bp::post_value(h,board):bp::percentile(bp::hand_id(h),s.live.count());
            auto a=bp::lookup(s,p.legacy(s),strength,rules(room),style==1?room:-1);
            int last=1;
            for(int j=0;j<4;++j)if(a.prob[j]>0){
                last=j;
                if((u-=a.prob[j])<0)break;
            }
            return a.choice.moves[last];
        }
        if(style==3){
            if(model->calibrated) {
                Advice advise(*model,s,p,h,board,room);
                float noise=temp/std::max(model->tuning.temperature,1e-5f);
                const auto p2=distribution(advise.menu,advise.scores,
                    s.street?model->control.post_temp*noise:temp);
                return advise.menu.move[choose(p2,u)];
            }
            Menu m(s,p,room);
            auto y=model->eval(features(s,p,*v,m,room));
            auto prob=distribution(m,utility(y,m,model->tuning),temp);
            return m.move[choose(prob,u)];
        }
        const auto& t=p.st[s.street];
        const auto a=s.actor;
        const int n=s.live.count(),pos=position(a,s.button()),cost=s.call(),pot=s.pot+cost;
        const int price=cost+s.bet[a];
        const float odds=float(cost)/pot;
        auto raise=[&](long long to){return Action{Kind::Raise,int(std::clamp<long long>(to,s.min_to(),s.max_to()))};};
        const Action pass{cost?Kind::Call:Kind::Check};
        if(!s.street){
            const int id=bp::hand_id(h);
            double q=.42*bp::percentile(id,2)+.58*bp::percentile(id,6);
            float late=pos>=5 && pos<=7;
            float width=.13f+.014f*pos+.091f*late+loose;
            if(!t.raises)width+=.024f*t.flats+(pos==7?.12f:0);
            else {
                float tight=(t.raises==1?.155f:t.raises==2?.065f:.026f);
                width=tight*(.86f+.44f*late+.6f*(pos==8)+1.9f*loose+
                   .40f*(position(t.first,s.button())>=5)+.75f*(stick-1)+.095f*t.flats)*
                   clip(1.52f-2.34f*odds,.48f,1.48f);
            }
            float edge=t.raises>1?.025f:.073f;
            double play=clip(.5f+(q-1+width)/(2*edge));
            if(!cost)play=1;
            double attack=t.raises?
                (q>1.-width*(t.raises==1?.45:.39)?aggression:.16*bluff):
                (q>.96?.55+.44*aggression:aggression);
            double chance=play*std::min(.99,attack);
            if(q>.998)play=1;
            if(s.can_raise()&&u<chance){
                double amount=!t.raises?6*(1.62+1.9*size+.87*t.flats):price+pot*size;
                if(amount>s.max_to()*.69)amount=s.max_to();
                return raise(std::llround(amount));
            }
            return u<play?pass:Action{Kind::Fold};
        }
        float high=bp::post_value(h,board);
        float q=clip(high-(n-2)*.046f);
        float edge=.26f+odds*1.08f+.08f*t.raises+float(cost)/s.stack[a]*.085f;
        float defend=clip(.5f+2.55f*(q-edge)+.56f*(stick-1));
        if(!cost)defend=1;
        float attack=q>.87f?aggression+.18f:q>.70f?aggression*.61f:
            q<.42f?bluff/std::max(1.f,n*.45f):.21f*aggression;
        if(cost)attack*=q>.83f?.76f:.38f;
        if(t.raises>=2&&q<.88f)attack*=.23f;
        if(s.can_raise()&&u<clip(attack)){
            auto to=price+std::llround(pot*size);
            if(to>.75*s.max_to())to=s.max_to();
            return raise(to);
        }
        return u<attack+(1-attack)*defend?pass:Action{Kind::Fold};
    }
};
using Roster=std::array<Player,9>;
inline Player random_player(Stream& rng,const std::vector<Model>& models,double share) {
    Player a;
    if(!models.empty()&&rng.unit()<share){
        a.style=3;
        a.model=&models[rng.unit()<.7?models.size()-1:rng.index(int(models.size()))];
        a.temp=a.model->tuning.temperature*(.5+rng.unit()*2.);
        return a;
    }
    double style=rng.unit();
    if(style<.16)a.style=1;
    else if(style<.25)a.style=2;
    else {
        a.loose=-.10+.40*rng.unit();
        a.aggression=.27+.66*rng.unit();
        a.stick=.57+.99*rng.unit();
        a.bluff=.018+.26*rng.unit();
        a.size=.25+.90*rng.unit();
        if(style>.88){a.stick+=.35;a.aggression*=.52;a.loose+=.12;a.bluff*=.38;}
        if(style>.80&&style<=.88){a.size+=.39;a.aggression=.94;a.bluff+=.24;}
    }
    return a;
}
inline Action decide(Deal& d,const Betting& s,const Trace& tr,const Roster& table,int panel) {
    const auto& actor=table[s.actor];
    return actor.decide(s,tr.path,panel,d.hole[s.actor],d.board[s.street],
                        actor.style==3&&!actor.model->calibrated?&d.cards(s):nullptr,d.draw(s,tr));
}

// A single rollout, not an omniscient action selection. Later actors only
// learn each new board prefix after the preceding betting round has closed.
inline int onward(Deal& d,const Betting& root,const Trace& path,Action first,
                  const Roster& table,int panel){
    const int a=root.actor;
    Betting s=root;
    Trace tr=path;
    tr.act(s,first);
    while(!s.done()&&s.live[a])tr.act(s,decide(d,s,tr,table,panel));
    if(!s.live[a])return root.paid[a]-s.paid[a];
    return settle(s,s.button(),6,rules(panel),d.rank).net[a]+root.paid[a];
}

struct Row {
    Vector x{};
    std::array<float,5> y{},mask{};
    std::array<float,6> extra{};
};
static_assert(sizeof(Row)==128*4);
inline Row targets(Deal& d,const Betting& s,const Trace& tr,const Roster& table,int panel) {
    Menu m(s,tr.path,panel);
    Row r;
    r.x=features(s,tr.path,d.cards(s),m,panel);
    for(int k=0;k<actions;++k)if(m.ok[k]||k==0){
        r.y[k]=onward(d,s,tr,m.move[k],table,panel)/m.scale;
        r.mask[k]=1;
    }
    // For diagnostics only. Excluded from inference.
    r.extra={float(panel),float(s.street),float(s.actor),float(s.pot),float(m.call),float(m.scale)};
    return r;
}
} // namespace wpk2::sim
