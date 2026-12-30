// Offline, one river wager after two checks. Fix the public ranges and the
// modeled callers. Each unilateral best response conditions on that player's
// own cards and observed actions only. Bets can be called or folded, never
// raised. No oracle cards or actual private holdings enter this program.
#include "wpk9_v2/resolve.hpp"
#include "hu/decision.hpp"
#include <iostream>
#include <map>
#include <string>

namespace {
using namespace wpk2;
using namespace wpk2::look;
using hu::Json;
constexpr int n=1081; // C(47, 2)
constexpr std::int64_t assignments=std::int64_t(n)*990*903;
using Row=std::array<double,n>;
using Value=std::array<std::array<double,3>,3>;
using Trio=std::array<int,3>;
void ensure(bool ok){if(!ok)throw std::runtime_error("invalid conditional river game");}
double dot(const Row& x,const Row& y){return std::inner_product(x.begin(),x.end(),y.begin(),0.);}
Row multiply(const Row& x,const Row& y){
    Row v;
    for(int i=0;i<n;++i)v[i]=x[i]*y[i];
    return v;
}
void add(Row& x,const Row& y){for(int i=0;i<n;++i)x[i]+=y[i];}
double total(const Row& x){return std::accumulate(x.begin(),x.end(),0.);}
Row follow(const Row& p,const Row& call,bool yes){
    Row v;
    for(int i=0;i<n;++i)v[i]=p[i]*(yes?call[i]:1-call[i]);
    return v;
}
int order(int a,int b){return 1+(b>a)-(b<a);}
struct Weight {
    double all=0;
    std::array<double,52> held{};
    void add(double x,Hand h){all+=x;held[h[0]]+=x;held[h[1]]+=x;}
    double omit(Hand h)const{return all-held[h[0]]-held[h[1]];}
};
struct Cards3 {
    std::array<Hand,n> hand{};
    std::array<int,n> rank{};
    std::array<uint64_t,n> bits{};
    // For one private hand i, group hands of the third player by rank
    // relative to i. Remove all collisions with j by inclusion-exclusion.
    // Only hand j contains BOTH of its cards, so add it back once. Utility
    // depends only on each rival being worse, tied or better, even in side
    // pots. No ordering of the two rivals against one another is required.
    Row integrate(const Row& y,const Row& z,const Value& v,Row* mass=nullptr)const{
        Row out{};
        for(int i=0;i<n;++i){
            std::array<Weight,3> w{};
            for(int k=0;k<n;++k)if(!(bits[i]&bits[k]))
                w[order(rank[i],rank[k])].add(z[k],hand[k]);
            double u=0,p=0;
            for(int j=0;j<n;++j)if(!(bits[i]&bits[j])&&y[j]){
                int a=order(rank[i],rank[j]);
                auto h=hand[j];
                double l=w[0].omit(h),t=w[1].omit(h),r=w[2].omit(h);
                const auto& m=v[a];
                u+=y[j]*(l*m[0]+t*m[1]+r*m[2]+z[j]*m[a]);
                if(mass)p+=y[j]*(l+t+r+z[j]);
            }
            out[i]=u;
            if(mass)(*mass)[i]=p;
        }
        return out;
    }
};

struct Payout {
    std::array<Value,3> u{};
    int fee=0;
    Payout()=default;
    Payout(const Betting& root,const Betting& end,const Trio& seat){
        ensure(end.done());
        fee=fee_chips(end.pot,6,true,rules(0));
        for(int i=0;i<3;++i)for(int j=0;j<3;++j)for(int k=0;k<3;++k){
            Chips rank{};
            rank[seat[i]]=1;
            rank[seat[(i+1)%3]]=j;
            rank[seat[(i+2)%3]]=k;
            const auto r=settle(end,root.button(),6,rules(0),rank);
            ensure(r.fee==fee);
            u[i][j][k]=r.net[seat[i]]+root.paid[seat[i]];
        }
        // Cross-check all weak orderings, including all ties and odd chips.
        for(int x=0;x<27;++x){
            Trio ranks{x%3,(x/3)%3,x/9};
            Chips scores{};
            for(int i=0;i<3;++i)scores[seat[i]]=ranks[i];
            auto r=settle(end,root.button(),6,rules(0),scores);
            int paid=0;
            for(int i=0;i<3;++i){
                int v=r.net[seat[i]]+root.paid[seat[i]];
                ensure(v==u[i][order(ranks[i],ranks[(i+1)%3])][order(ranks[i],ranks[(i+2)%3])]);
                paid+=v;
            }
            ensure(paid+r.fee==root.pot);
        }
    }
};

struct Game:Cards3 {
    Trio seat;
    std::array<Row,3> reach{},field{};
    std::vector<Cards> texture;
    Row root{};
    double normalizer=0;
    Game()=default;
    Game(const Trio& seats,const Board& board,const Bundle& model,const History& hist):seat(seats){
        ensure(board.size()==5);
        // This constructor takes two excluded cards as well as a board.
        // Passing two cards ALREADY on the board removes no extra cards.
        Deck d({board[3],board[4]},board);
        ensure(std::popcount(d.occupied)==5);
        for(int i=0;i<3;++i){
            Range range;
            ensure(range.infer(seat[i],model,d,hist,public_prefixes(board),0,
                Deadline{Clock::now()+std::chrono::seconds(5)})&&range.combos.size()==n);
            for(int j=0;j<n;++j){
                const auto& c=range.combos[j];
                if(!i){
                    hand[j]=c.hand;
                    bits[j]=c.bits;
                    rank[j]=hu::rank7(c.hand,board);
                    texture.emplace_back(c.hand,board);
                }
                ensure(bits[j]==c.bits&&c.weight>=0&&c.field>=0&&c.field<=1);
                reach[i][j]=c.weight;
                field[i][j]=c.field;
            }
            ensure(std::abs(total(reach[i])-1)<1e-7);
        }
        Row mass;
        integrate(reach[1],reach[2],{},&mass);
        root=multiply(mass,reach[0]);
        normalizer=total(root);
        ensure(normalizer>0&&normalizer<=1.0000001);
        for(double& v:root)v/=normalizer;
    }
    Row calls(const Bundle& m,const Betting& state,const Path& path,int i)const{
        ensure(state.actor==seat[i]&&state.call()>0);
        Row result;
        const Menu menu(state,path,0);
        for(int j=0;j<n;++j){
            auto x=features(state,path,texture[j],menu,0);
            auto logits=m.likelihood.nets[0].eval(x);
            auto call=[&](int k){
                auto p=predict(logits,menu,k);
                double sum=double(p[0])+p[fold];
                return sum>0?p[0]/sum:.5;
            };
            result[j]=std::lerp(call(1),call(0),field[i][j]);
            ensure(result[j]>=0&&result[j]<=1);
        }
        return result;
    }
};

struct Branch {
    bool check=false;
    std::array<Row,3> play{}; // hero probabilities by policy, then hand
    Row a{};
    std::array<Row,2> b{};
    std::array<std::array<Payout,2>,2> money{};
    Row value{};
    Row fee{};
    std::array<Row,2> takeA{};
    std::array<std::array<Row,2>,2> takeB{};
    Branch()=default;
    Branch(const Game& g,const Bundle& m,const Betting& s,const Path& path,Action move){
        auto one=s;
        auto p=path;
        p.add(s,move);
        one.act(s.actor,move);
        if(move.kind==Kind::Check){
            check=true;
            money[0][0]=Payout(s,one,g.seat);
            return;
        }
        ensure(move.kind==Kind::Raise);
        a=g.calls(m,one,p,1);
        for(int i=0;i<2;++i){
            auto two=one;
            auto after=p;
            auto y=Action{i?Kind::Call:Kind::Fold};
            after.add(one,y);
            two.act(one.actor,y);
            b[i]=g.calls(m,two,after,2);
            for(int j=0;j<2;++j){
                auto end=two;
                end.act(two.actor,Action{j?Kind::Call:Kind::Fold});
                money[i][j]=Payout(s,end,g.seat);
            }
        }
    }

    void prepare(const Game& g){
        for(int i=0;i<(check?1:2);++i){
            takeA[i]=follow(g.reach[1],a,i);
            for(int j=0;j<(check?1:2);++j){
                takeB[i][j]=follow(g.reach[2],b[i],j);
                auto& z=money[i][j];
                Row mass;
                add(value,g.integrate(takeA[i],takeB[i][j],z.u[0],&mass));
                for(int h=0;h<n;++h)fee[h]+=mass[h]*z.fee;
            }
        }
    }
};
struct Results {
    std::array<double,3> ev{},br{};
    std::array<double,2> after{};
    double fee=0;
};
Row optimal(const Row& fold_value,const Row& call_value,const Row& policy){
    Row out;
    for(int i=0;i<n;++i){
        double gap=call_value[i]-fold_value[i];
        out[i]=std::abs(gap)<1e-13?policy[i]:double(gap>0);
    }
    return out;
}
void evaluate(const Game& g,const Branch& move,int k,Results& out){
    // Roles 0,1,2 are the bettor, first responder and second responder.
    // Each vector keeps only the card index of the player maximizing.
    const auto h=multiply(g.reach[0],move.play[k]);
    const double base=dot(h,move.value);
    out.ev[0]+=base;
    out.fee+=dot(h,move.fee);
    if(move.check){
        out.after[0]+=base;
        out.after[1]+=base;
        for(int i=1;i<=2;++i){
            auto v=i==1?g.integrate(g.reach[2],h,move.money[0][0].u[i]):
                        g.integrate(h,g.reach[1],move.money[0][0].u[i]);
            out.ev[i]+=dot(g.reach[i],v);
            out.br[i]+=dot(g.reach[i],v);
        }
        return;
    }
    // B observes A's action. A must integrate BOTH possible reactions of B
    // before choosing. Only one player at a time deviates.
    std::array<Row,2> valA{},bestB{};
    for(int i=0;i<2;++i){
        std::array<Row,2> valB{};
        for(int j=0;j<2;++j){
            const auto& p=move.money[i][j].u;
            add(valA[i],g.integrate(move.takeB[i][j],h,p[1]));
            valB[j]=g.integrate(h,move.takeA[i],p[2]);
            out.ev[2]+=dot(move.takeB[i][j],valB[j]);
        }
        out.ev[1]+=dot(move.takeA[i],valA[i]);
        bestB[i]=optimal(valB[0],valB[1],move.b[i]);
        for(int j=0;j<2;++j)out.br[2]+=dot(follow(g.reach[2],bestB[i],j),valB[j]);
    }
    const Row bestA=optimal(valA[0],valA[1],move.a);
    for(int i=0;i<2;++i){
        const auto y=follow(g.reach[1],bestA,i);
        out.br[1]+=dot(y,valA[i]);
        for(int j=0;j<2;++j){
            const auto z=follow(g.reach[2],bestB[i],j);
            auto& u=move.money[i][j].u[0];
            out.after[0]+=dot(h,g.integrate(y,move.takeB[i][j],u));
            out.after[1]+=dot(h,g.integrate(move.takeA[i],z,u));
        }
    }
}


std::string key(Hand h){
    std::sort(h.begin(),h.end());
    return hu::cards(h);
}
Json scenario(const Bundle& model,const Json& q,const Json& rows){
    ensure(q.size()==5&&rows.is_array()&&rows.size()==n);
    auto board=hu::parse_cards(q.at("board").get<std::string>());
    Betting s(Start{q.at("stack").get<Chips>(),Seats(511),q.at("button"),3,6,3});
    Path path;
    History hist;
    Trio seats{q.at("seat").get<int>(),-1,-1};
    int checks=0;
    for(auto& step:q.at("actions")){
        ensure(step.size()==2&&!s.done()&&s.actor==step.at(0));
        auto a=hu::parse_action(step.at(1).get<std::string>());
        if(s.street==3){
            ensure(a.kind==Kind::Check&&checks<2);
            seats[++checks]=s.actor;
        }
        hist.push_back({s,path,a});
        path.add(s,a);
        s.act(s.actor,a);
    }
    ensure(s.street==3&&s.live.count()==3&&s.actor==seats[0]&&checks==2&&s.can_raise());
    const Game g(seats,board,model,hist);
    const Menu menu(s,path,0);
    std::map<std::string,int> index,slot;
    for(int i=0;i<n;++i)ensure(index.emplace(key(g.hand[i]),i).second);
    std::vector<Branch> moves;
    moves.reserve(actions);
    for(int j=0;j<actions;++j)if(menu.ok[j]){
        ensure(slot.emplace(hu::token(menu.move[j]),int(moves.size())).second);
        moves.emplace_back(g,model,s,path,menu.move[j]);
    }
    ensure(moves.size()>=2&&moves[0].check);
    double weight=0,tv=0,rawtv=0;
    for(const auto& row:rows){
        ensure(row.size()==7&&row.at(6).is_boolean());
        const auto hole=hu::parse_cards(row.at(0).get<std::string>());
        ensure(hole.size()==2);
        const auto id=key({hole[0],hole[1]});
        const int i=index.at(id);
        index.erase(id);
        double mix=row.at(5);
        ensure(mix>=0&&mix<=1);
        weight+=mix*g.root[i];
        auto avail=slot;
        for(int j=1;j<=4;++j)ensure(row.at(j).is_array()&&row.at(j).size()==moves.size());
        for(int j=0;j<int(moves.size());++j){
            const auto name=row.at(1).at(j).get<std::string>();
            auto& result=moves[avail.at(name)].play;
            avail.erase(name);
            for(int k=0;k<3;++k){
                result[k][i]=row.at(2+k).at(j);
                ensure(result[k][i]>=0&&result[k][i]<=1);
            }
            ensure(std::abs(result[2][i]-std::lerp(result[0][i],result[1][i],mix))<1.e-6);
        }
        for(int k=0;k<3;++k){
            double total=0;
            for(auto& m:moves)total+=m.play[k][i];
            ensure(std::abs(total-1)<1.e-6);
            for(auto& m:moves)m.play[k][i]/=total;
        }
        for(auto& m:moves){
            tv+=.5*g.root[i]*std::abs(m.play[2][i]-m.play[0][i]);
            rawtv+=.5*g.root[i]*std::abs(m.play[1][i]-m.play[0][i]);
        }
    }
    ensure(index.empty()&&tv<=rawtv+1.e-6);
    Row best{};
    best.fill(-std::numeric_limits<double>::infinity());
    for(auto& m:moves){
        m.prepare(g);
        for(int j=0;j<n;++j)best[j]=std::max(best[j],m.value[j]);
    }
    Json policies=Json::object();
    const std::array<std::string,3> names{"base","raw","protected"};
    for(int k=0;k<3;++k){
        Results r;
        r.br[0]=dot(best,g.reach[0]);
        double bets=0;
        for(auto& m:moves){
            if(!m.check)bets+=dot(m.play[k],g.root);
            evaluate(g,m,k,r);
        }
        double sum=r.fee;
        std::array<double,3> gain{};
        for(int i=0;i<3;++i){
            sum+=r.ev[i];
            ensure(r.br[i]+1.e-6>=r.ev[i]);
            gain[i]=(r.br[i]-r.ev[i])/g.normalizer;
            r.ev[i]/=g.normalizer;
            r.br[i]/=g.normalizer;
        }
        ensure(std::abs(sum/g.normalizer-s.pot)<1.e-5);
        for(auto& x:r.after)x/=g.normalizer;
        policies[names[k]]={{"expected",r.ev},{"best",r.br},{"gain",gain},
           {"nashConv",gain[0]+gain[1]+gain[2]},{"against",r.after},
           {"fee",r.fee/g.normalizer},{"bet",bets}};
    }
    return {{"hands",n},{"assignments",assignments},{"pot",s.pot},{"seats",seats},
        {"actions",moves.size()},{"weight",weight},{"rawTv",rawtv},{"tv",tv},
        {"normalizer",g.normalizer},{"policies",policies}};
}

// Completely separate loop over a small support. Aggregate by the cards
// known at the decision before choosing an action. Cross-check both
// baseline EV and how much the original bettor keeps after a deviation.
void direct(const Cards3& cards){
    Game g;
    static_cast<Cards3&>(g)=cards;
    Branch m;
    std::array<std::vector<int>,3> support;
    for(int i=0;i<3;++i)for(int j=0;j<24;++j){
        int k=(37*j+9*i)%n;
        support[i].push_back(k);
        g.reach[i][k]=(1.+j)/300.;
        m.play[0][k]=((k*7+5)%70)/70.;
        m.a[k]=(k%11)/10.;
        m.b[0][k]=(k%19)/18.;
        m.b[1][k]=(k%31)/30.;
    }
    for(int a=0;a<2;++a)for(int b=0;b<2;++b){
        auto& term=m.money[a][b];
        term.fee=1+a+b;
        for(int i=0;i<3;++i)for(int y=0;y<3;++y)for(int z=0;z<3;++z)
            term.u[i][y][z]=(i+1)*(y-2)+(a-1)*(z+1)+b*(y-z)-a*b*5;
    }
    m.prepare(g);
    Results fast;
    evaluate(g,m,0,fast);
    std::array<double,3> actual{};
    double fee=0;
    std::array<Row,2> pa{},ha{};
    std::array<std::array<Row,2>,2> pb{},hb{};
    for(int x:support[0])for(int y:support[1])for(int z:support[2]){
        if((g.bits[x]&g.bits[y])||((g.bits[x]|g.bits[y])&g.bits[z]))continue;
        double w=g.reach[0][x]*g.reach[1][y]*g.reach[2][z]*m.play[0][x];
        auto rel=[&](int i,int j){return order(g.rank[i],g.rank[j]);};
        for(int a=0;a<2;++a)for(int b=0;b<2;++b){
            double fy=a?m.a[y]:1-m.a[y],fz=b?m.b[a][z]:1-m.b[a][z];
            const auto& t=m.money[a][b];
            double u=t.u[0][rel(x,y)][rel(x,z)],v=t.u[1][rel(y,z)][rel(y,x)],r=t.u[2][rel(z,x)][rel(z,y)];
            actual[0]+=w*fy*fz*u;
            actual[1]+=w*fy*fz*v;
            actual[2]+=w*fy*fz*r;
            fee+=w*fy*fz*t.fee;
            pa[a][y]+=w*fz*v;
            ha[a][y]+=w*fz*u;
            pb[a][b][z]+=w*fy*r;
            hb[a][b][z]+=w*fy*u;
        }
    }
    auto matches=[](double a,double b){ensure(std::abs(a-b)<1.e-10);};
    matches(fee,fast.fee);
    for(int i=0;i<3;++i)matches(actual[i],fast.ev[i]);
    for(int role=1;role<=2;++role){
        double optimum=0,opposite=0;
        for(int i:support[role])for(int k=0;k<role;++k){
            const auto& pay=role==1?pa:pb[k];
            const auto& alt=role==1?ha:hb[k];
            double opt=std::max(pay[0][i],pay[1][i]);
            optimum+=opt;
            if(std::abs(pay[0][i]-pay[1][i])<1.e-14)
                opposite+=std::lerp(alt[0][i],alt[1][i],role==1?m.a[i]:m.b[k][i]);
            else opposite+=alt[opt==pay[1][i]][i];
        }
        matches(optimum,fast.br[role]);
        matches(opposite,fast.after[role-1]);
    }
}
void test(){
    Cards3 v;
    int at=0;
    for(int a=0;a<47;++a)for(int b=0;b<a;++b){
        v.hand[at]={a,b};
        v.bits[at]=mask(v.hand[at]);
        v.rank[at++]=(31*a+13*b)%8;
    }
    ensure(at==n);
    direct(v);
    Row y,z,mass;
    Value p{};
    y.fill(1);
    v.integrate(y,y,p,&mass);
    for(double x:mass)ensure(x==990*903);
    ensure(total(mass)==double(assignments));
    for(int a=0;a<3;++a)for(int b=0;b<3;++b)p[a][b]=(a-1)*7+b;
    for(int rep=1;rep<=3;++rep){
        y.fill(0);
        z.fill(0);
        for(int j=0;j<48;++j){
            y[(j*67+rep*31)%n]=(j+2)/51.;
            z[(j*89+rep*17)%n]=1./(j+1);
        }
        auto fast=v.integrate(y,z,p,&mass);
        for(int i=0;i<n;++i){
            double ref=0,count=0;
            for(int j=0;j<n;++j)if(y[j]&&!(v.bits[i]&v.bits[j])){
                for(int k=0;k<n;++k)if(z[k]&&!(v.bits[k]&(v.bits[i]|v.bits[j]))){
                    ref+=y[j]*z[k]*p[order(v.rank[i],v.rank[j])][order(v.rank[i],v.rank[k])];
                    count+=y[j]*z[k];
                }
            }
            ensure(std::abs(fast[i]-ref)<1.e-9&&std::abs(mass[i]-count)<1.e-9);
        }
    }
    Row a{},b{},prior{};
    prior.fill(.75);
    a[0]=1;b[1]=1;
    auto reply=optimal(a,b,prior);
    ensure(reply[0]==0&&reply[1]==1&&reply[2]==.75);
    std::cout<<"PASS "<<assignments<<" disjoint triples, "<<(3*n)<<" weighted marginals, ties\n";
}
} // namespace
int main(int argc,char** argv)try{
    ensure(argc==2);
    if(std::string(argv[1])=="--check"){test();return 0;}
    Json data;
    std::cin>>data;
    ensure(data.size()==2);
    const Bundle model(argv[1]);
    std::cout<<scenario(model,data.at("view"),data.at("rows")).dump()<<'\n';
}catch(const std::exception& ex){
    std::cerr<<"Three-way diagnostic failed: "<<ex.what()<<'\n';
    return 1;
}

