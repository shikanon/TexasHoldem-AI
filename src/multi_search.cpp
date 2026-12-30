#include "multi/search.hpp"
#include "multi/threshold.hpp"
#include "multi/equity.hpp"
#include "multi/texture.hpp"
#include "multi/refinement.hpp"
#include "multi/continuation.hpp"
#include <optional>

#include <algorithm>
#include <cmath>
#include <map>
#include <numeric>
#include <unordered_map>

namespace multi {
namespace {
using hu::Action;
using hu::Board;
using hu::Hand;
using hu::Json;
using hu::Kind;
using hu::Rng;

struct Limit {};
struct Combo {
    Hand hand;
    std::uint64_t mask;
    std::array<double,4> strength{};
    int bucket, response;
    double compact=0;
};

double unit(Rng& rng) { return double(rng() >> 11) * 0x1p-53; }
int preclass(Hand h) { return bp::hand_id(h); }
double pre_pct(int id,int field) { return bp::percentile(id,field); }

std::string label(int id, int street, bool multiway) {
    if (multiway && (street==1 || street==2)) return "texture_" + std::to_string(id);
    if (street) return "percentile_" + std::to_string(id);
    const std::string ranks = "23456789TJQKA";
    const int a = id/13, b = id%13;
    return std::string{ranks[std::max(a,b)],ranks[std::min(a,b)]} + (a == b ? "" : a>b ? "s" : "o");
}

// A transparent hand-ordering proxy, NOT a trained equity or population model.
// Each historical action uses only its own public prefix. Correct for ties by
// using the mid-rank among the possible hands at that street.
int order(Hand h, const Board& board) {
    if (board.empty()) {
        const int high = std::max(h[0]%13,h[1]%13), low = std::min(h[0]%13,h[1]%13);
        return high == low ? 78 + 8*high : 6*high+4*low+10*(h[0]/13 == h[1]/13)
                                                + 3*std::max(0,4-high+low);
    }
    if (board.size()==5) return hu::rank7(h,board);
    std::array<int,5> five{h[0],h[1],board[0],board[1],board[2]};
    int best = hu::rank5(five);
    if (board.size() == 4) {
        for (auto& v : five) {
            const int original = v;
            v = board[3];
            best = std::max(best,hu::rank5(five));
            v = original;
        }
    }
    return best;
}

void percentiles(std::array<double,52*52>& table, const Board& board) {
    std::vector<std::pair<int,int>> v;
    for (int a=0; a<52; ++a) for (int b=a+1; b<52; ++b) {
        if (std::find(board.begin(),board.end(),a) == board.end() &&
            std::find(board.begin(),board.end(),b) == board.end())
            v.emplace_back(order({a,b},board),52*a+b);
    }
    std::sort(v.begin(),v.end());
    for (std::size_t i=0, end; i<v.size(); i=end) {
        end=i+1;
        while (end<v.size() && v[i].first==v[end].first) ++end;
        for (auto j=i; j<end; ++j) table[v[j].second] = double(i+end)/(2*v.size());
    }
}

double likelihood(const PublicAction& a, double strength) {
    const double price = double(a.call)/(a.pot+a.call);
    const double fold = a.call ? (0.04 + 0.89/(1+std::exp(7*(strength-0.28-price)))) : 0;
    if (a.action.kind == Kind::Fold) return fold;
    const double raise = a.can_raise ? 0.045+0.62*std::pow(strength,3) : 0;
    if (a.action.kind != Kind::Raise) return (1-fold)*(1-raise);
    // Conditional on raising, distinguish large raises from the remaining sizes.
    const bool large = a.action.to-a.to_call > (a.pot+a.call)*0.67;
    const double pLarge = 0.20 + 0.37*strength;
    return (1-fold)*raise*(large ? pLarge : 1-pLarge);
}

// A prior over three action families. More available sizes must not by
// itself imply more raises. These smooth curves are research parameters.
struct Mix { double fold, raise; };
Mix prior(double strength, double price, int street, int field, bool pressure, bool late) {
    const double extra=std::min(7,field-2);
    const double boundary=street ? .29+.034*extra+.79*price :
        .31+.043*extra+1.05*price+.11*pressure-.055*late;
    const double taper=std::min(1.,(1.-strength)/.08);
    const double fold=price ? .002+.99*taper/(1.+std::exp(13.*(strength-std::min(.94,boundary)))) : 0.;
    const double cut=street ? .77+.018*extra+.065*pressure :
        .65+.029*extra+.126*pressure-.05*late;
    const double raise=.025+.84/(1.+std::exp(19.*(cut-strength)));
    return {fold,(1-fold)*raise};
}

double range_likelihood(const PublicAction& a, double strength, int bb, int button) {
    const double price=double(a.call)/(a.pot+a.call);
    const auto m=prior(strength,price,a.street,a.live,a.to_call>(a.street ? 0 : bb),
                       a.seat==button || (a.seat+1)%max_seats==button);
    if (a.action.kind==Kind::Fold) return m.fold;
    if (a.action.kind!=Kind::Raise) return 1.-m.fold-(a.can_raise ? m.raise : 0.);
    const double size=double(a.action.to-a.to_call)/(a.pot+a.call);
    const double large=.08+.66*strength*strength;
    return m.raise*(size>.75 ? large : 1.-large);
}

struct Sample {
    Chips score{}, bucket{}, response{};
    std::array<ContinuationStyle,max_seats> styles{};
    double weight=1.;
    std::array<double,max_seats> strength{}, compact{};
    struct Future {
        double equity, lead, defend, sizing;
        Shares shares{};
        double react=0;
        Hand own{};
        std::array<int,5> visible{};
        std::uint64_t seed=0;
        mutable std::optional<Continuation> cached{};
    };
    std::array<std::array<Future,max_seats>,4> future{};
};

struct Rollouts {
    ContinuationStyle style;
    unsigned seed;
    int root_actor;
    std::array<std::uint64_t,2> sequence{};
    std::array<std::uint64_t,4> actions{};
    void assign(Sample& sample,const Betting& root,bool paired) {
        // Paired fallbacks must not advance the stream used by public solves.
        // Reuse the seat draw across branches, streets and traversers.
        const auto stream=hu::derive(seed,paired ? 21 : 20);
        const auto i=sequence[paired]++;
        for (int seat=0;seat<max_seats;++seat) if (seat!=root.actor && root.live[seat])
            sample.styles[seat]=style==ContinuationStyle::Mixed ?
                ContinuationStyle(hu::derive(stream,max_seats*i+seat)%4) : style;
    }
};

// The continuation player only sees its own cards and this board prefix.
// Resample hypothetical opponents AND future boards independently from the
// real runout. Equity here is a noisy heads-up input to a multiway heuristic.
Sample::Future future_view(Hand h, Board prefix, Rng& rng) {
    const auto n=prefix.size();
    std::uint64_t known = (1ULL<<h[0])|(1ULL<<h[1]);
    for (auto c:prefix) known |= 1ULL<<c;
    prefix.resize(5);
    double wins=0;
    constexpr int trials=12;
    for (int i=0;i<trials;++i) {
        auto used=known;
        auto take=[&] {
            int c;
            do { c=std::uniform_int_distribution<int>(0,51)(rng); } while (used & (1ULL<<c));
            used|=1ULL<<c;
            return c;
        };
        const Hand other{take(),take()};
        for (auto j=n;j<5;++j) prefix[j]=take();
        int a=hu::rank7(h,prefix), b=hu::rank7(other,prefix);
        wins+=a>b ? 1.0 : a==b ? 0.5 : 0.0;
    }
    return {wins/trials,unit(rng),unit(rng),unit(rng)};
}

class Ranges {
    std::vector<Combo> combos;
    std::array<std::vector<double>,max_seats> cumulative;
    std::uint64_t board_mask = 0;
    Board board;
    bool multiway;
    std::array<std::vector<int>,169> classes;
    std::array<double,169> class_mass{};
    std::array<std::array<double,169>,2> bucket_avg{};
    std::array<std::array<double,16>,8> pre_response{};
    std::array<std::array<double,169>,2> post_avg{};
    bool stratified=false, condition_views=false;
    Seats root_live;
    std::array<std::array<double,52>,9> marginals{};
    std::array<std::array<double,52*52>,9> mass{};
    // Probability a range avoids every card already allocated. Subtract
    // singles and restore pairs counted twice. A hand has only two cards.
    double available(int seat,std::uint64_t blocked) const {
        double z=1;
        while (blocked) {
            int a=std::countr_zero(blocked);
            z-=marginals[seat][a];
            blocked&=blocked-1;
            for (auto rest=blocked;rest;rest&=rest-1)
                z+=mass[seat][52*a+std::countr_zero(rest)];
        }
        return z;
    }
    // A bounded number of CDF attempts, then an exact conditional CDF
    // scan. A blocked top combo can never stall the foreground search.
    std::pair<Hand,double> compatible(int seat,std::uint64_t blocked,Rng& rng) const {
        const auto& w=cumulative[seat];
        const double z=available(seat,blocked&~board_mask);
        for (int trial=0;trial<12;++trial) {
            const auto k=std::upper_bound(w.begin(),w.end(),unit(rng))-w.begin();
            const auto& c=combos[k];
            if (!(c.mask&blocked)) return {c.hand,z};
        }
        double threshold=unit(rng)*z;
        const Combo* last=nullptr;
        for (const auto& c:combos) if (!(c.mask&blocked)) {
            last=&c;
            threshold-=mass[seat][52*c.hand[0]+c.hand[1]];
            if (threshold<=0) break;
        }
        if (!last) throw std::logic_error("no compatible hand");
        return {last->hand,z};
    }
public:
    const bool v4;
    Rollouts* const experiment;
    mutable int views=0, shrunk=0, tempered=0, fallback=0;
    mutable double ess_total=0, adjusted=0;
    Quote quote(const Betting& s,const Sample::Future& v,Fees f) const {
        if (!v4) return quote_call(s,v.shares,f);
        if (!v.cached) {
            Rng local(v.seed);
            Board visible(v.visible.begin(),v.visible.begin()+2+s.street);
            if (condition_views) {
                v.cached=continuation_view(v.own,visible,s.actor,root_live,local,
                    [&](int seat,std::uint64_t blocked,Rng& rng) {
                        return compatible(seat,blocked,rng);
                    });
            } else {
                v.cached=continuation_view(v.own,visible,s.actor,root_live,local,
                    [](int,Hand) {return 1.;});
            }
            ++views;
            ess_total+=v.cached->ess;
            shrunk+=v.cached->ess<4.;
            adjusted+=v.cached->adjusted_ess;
            tempered+=v.cached->tempered;
            fallback+=v.cached->fallback;
        }
        return continuation_quote(s,*v.cached,f);
    }
    bool uniform_root() const { return stratified; }
    double compact_strength(bool responder,int id) const { return post_avg[responder][id]; }
    double prior_strength(bool responder, int bucket, int field) const {
        if (board.empty()) return responder ? pre_response[field-2][bucket] : pre_pct(bucket,field);
        return bucket_avg[responder][bucket];
    }
    Ranges(const Betting& root, const std::vector<PublicAction>& events, const Board& known,
           double stop, bool enhanced, bool research, Rollouts* audit) :
        board(known), multiway(enhanced), root_live(root.live), v4(research), experiment(audit) {
        condition_views=v4 && !events.empty();
        stratified=multiway && !root.street && (events.empty() || v4);
        for (int card : known) board_mask |= 1ULL << card;
        std::array<std::array<double,52*52>,4> tables{};
        std::array<Texture,4> textures{};
        for (int st=0; st<=root.street; ++st) {
            const Board prefix(known.begin(),known.begin()+(st?st+2:0));
            percentiles(tables[st],prefix);
            if (multiway && st) textures[st]=Texture(prefix,tables[st]);
            if (hu::now_ms()>=stop) throw Limit{};
        }
        for (int a=0; a<52; ++a) for (int b=a+1; b<52; ++b) {
            const auto mask = (1ULL<<a)|(1ULL<<b);
            if (mask & board_mask) continue;
            Combo c{{a,b},mask,{},0,0};
            for (int st=0;st<=root.street;++st) c.strength[st] = tables[st][52*a+b];
            c.bucket = root.street ? int(c.strength[root.street]*32) : preclass(c.hand);
            c.response=int(c.strength[root.street]*16);
            if (multiway) {
                if (!root.street) {
                    c.strength[0]=pre_pct(c.bucket,root.live.count());
                    c.response=int(c.strength[0]*16);
                    classes[c.bucket].push_back(int(combos.size()));
                }
                for (int st=1;st<=root.street;++st) {
                    const auto view=textures[st].classify(c.hand,c.strength[st]);
                    c.strength[st]=view.strength;
                    if (st==root.street) {
                        c.bucket=view.bucket;
                        c.response=view.response;
                    }
                }
            }
            if (v4 && root.street) c.compact=bp::post_value(c.hand,known);
            combos.push_back(c);
        }
        for (int side=0;side<2;++side) {
            std::array<int,169> count{};
            for (const auto& c:combos) {
                const int id=side ? c.response : c.bucket;
                ++count[id];
                post_avg[side][id]+=c.compact;
                bucket_avg[side][id]+=c.strength[root.street];
                if (multiway && side && !root.street)
                    for (int n=2;n<=9;++n) pre_response[n-2][id]+=pre_pct(c.bucket,n);
            }
            for (int j=0;j<169;++j) if (count[j]) {
                post_avg[side][j]/=count[j];
                bucket_avg[side][j]/=count[j];
                if (multiway && side && !root.street) for (auto& row:pre_response) row[j]/=count[j];
            }
        }
        for (int seat=0; seat<max_seats; ++seat) {
            auto& weights = cumulative[seat];
            weights.resize(combos.size());
            for (const auto& e : events) if (e.seat==seat) {
                if (hu::now_ms()>=stop) throw Limit{};
                for (std::size_t i=0; i<combos.size(); ++i) {
                    const auto& c=combos[i];
                    double strength=multiway && !e.street ? pre_pct(preclass(c.hand),e.live) : c.strength[e.street];
                    weights[i]+=std::log(multiway ? range_likelihood(e,strength,root.big_blind(),root.button()) :
                                                   likelihood(e,strength));
                }
            }
            const auto max_log = *std::max_element(weights.begin(),weights.end());
            double sum = 0;
            for (std::size_t i=0;i<weights.size();++i) {
                const double w=std::exp(weights[i]-max_log);
                if (multiway && !root.street && seat==root.actor) class_mass[combos[i].bucket]+=w;
                weights[i]=sum+=w;
            }
            for (auto& w:weights) w/=sum;
            if (multiway && !root.street && seat==root.actor) for (auto& w:class_mass) w/=sum;
            if (v4) {
                // A small uniform component prevents pathological histories
                // from putting all mass on just a few mutually blocked cards.
                if (seat==root.actor && !root.street) class_mass.fill(0.);
                double prev=0;
                for (std::size_t j=0;j<combos.size();++j) {
                    const auto& c=combos[j];
                    weights[j]=.995*weights[j]+.005*(j+1)/combos.size();
                    if (j+1==combos.size()) weights[j]=1.;
                    double w=weights[j]-prev;
                    prev=weights[j];
                    mass[seat][52*c.hand[0]+c.hand[1]]=w;
                    for (int card:c.hand) marginals[seat][card]+=w;
                    if (seat==root.actor && !root.street) class_mass[c.bucket]+=w;
                }
            }
        }
    }
    const Combo& find(Hand h) const {
        std::sort(h.begin(),h.end());
        for (const auto& c : combos) if (c.hand == h) return c;
        throw std::invalid_argument("unavailable hand");
    }

    Sample deal(const Betting& root, Rng& rng, double stop, Rng* rollout, const Combo* hero=nullptr, int stratum=-1) const {
        // Restart the entire draw after ANY collision. Redrawing just the last
        // player would skew the earlier seats. Folded seats retain dead cards.
        std::array<const Combo*,max_seats> draw{};
        std::uint64_t mask;
        const bool proposal=multiway && !hero && !root.street;
        double ratio=1.;
        for (int attempt=0;;++attempt) {
            if (attempt%32==0 && hu::now_ms()>=stop) throw Limit{};
            mask = board_mask;
            if (hero) {
                draw[root.actor]=hero;
                mask |= hero->mask;
            }
            if (proposal) {
                // With no prior actions all classes have identical collision
                // acceptance. Otherwise resample the class on every restart.
                const int id=stratum>=0 ? stratum : std::uniform_int_distribution<int>(0,168)(rng);
                const auto& members=classes[id];
                const int j=std::uniform_int_distribution<int>(0,int(members.size())-1)(rng);
                draw[root.actor]=&combos[members[j]];
                mask|=draw[root.actor]->mask;
            }
            int i=0;
            for (; i<max_seats; ++i) {
                if ((proposal || hero) && i==root.actor) continue;
                const auto& w = cumulative[i];
                if (proposal && v4) {
                    // Sample from the remaining mass, restoring the skipped
                    // normalizers in the importance weight. Divide by a
                    // fixed uniform-deck probability to keep scale near 1.
                    int remaining=52-std::popcount(mask);
                    ratio*=available(i,mask)*1326/(remaining*(remaining-1)/2);
                    for (int tries=0;;++tries) {
                        draw[i]=&combos[std::upper_bound(w.begin(),w.end(),unit(rng))-w.begin()];
                        if (!(draw[i]->mask&mask)) break;
                        if ((tries&31)==31 && hu::now_ms()>=stop) throw Limit{};
                    }
                } else {
                    draw[i]=&combos[std::upper_bound(w.begin(),w.end(),unit(rng))-w.begin()];
                    if (draw[i]->mask & mask) break;
                }
                mask |= draw[i]->mask;
            }
            if (i==max_seats) break;
        }
        Board run = board;
        while (run.size()<5) {
            int c = std::uniform_int_distribution<int>(0,51)(rng);
            if (mask & (1ULL<<c)) continue;
            run.push_back(c);
            mask |= 1ULL<<c;
        }
        Sample result;
        if (experiment && root.street<3) experiment->assign(result,root,hero!=nullptr);
        // Correct the public root proposal for every traverser. The common
        // acceptance factor cancels. Within a class each suit is equiprobable.
        if (proposal) result.weight=ratio*169.*class_mass[draw[root.actor]->bucket];
        for (int i=0;i<max_seats;++i) if (root.live[i]) {
            result.bucket[i] = draw[i]->bucket;
            result.compact[i]=draw[i]->compact;
            result.response[i] = draw[i]->response;
            result.score[i] = hu::rank7(draw[i]->hand,run);
            result.strength[i] = draw[i]->strength[root.street];
            if (rollout && root.stack[i]) {
                for (int st=root.street+1;st<=3;++st) {
                    Board prefix(run.begin(),run.begin()+st+2);
                    auto& view=result.future[st][i];
                    if (!multiway) view=future_view(draw[i]->hand,prefix,*rollout);
                    else {
                        // A separate stream per agent and street prevents the
                        // number of equity draws from affecting other seats.
                        if (v4) {
                            view.own=draw[i]->hand;
                            std::copy(prefix.begin(),prefix.end(),view.visible.begin());
                            view.seed=(*rollout)();
                            view.lead=unit(*rollout);
                            view.defend=unit(*rollout);
                            view.sizing=unit(*rollout);
                            view.react=unit(*rollout);
                            continue;
                        }
                        Rng local((*rollout)());
                        view={0,unit(local),unit(local),unit(local)};
                        view.react=unit(local);
                        view.shares=field_shares(draw[i]->hand,prefix,int(root.live.count())-1,local);
                    }
                }
            }
        }
        return result;
    }

    // Conditional on the visible board and the actor's hand. This reference
    // case integrates the lone opponent's model exactly, ignoring fold effects.
    double river_call(const Betting& after, Fees fees, int hero, int paid, Hand h, double stop) const {
        const auto mask = (1ULL<<h[0])|(1ULL<<h[1]);
        int opp=0;
        while (!after.live[opp] || opp==hero) ++opp;
        Chips scores{};
        scores[hero] = hu::rank7(h,board);
        double total=0, value=0;
        for (std::size_t i=0; i<combos.size(); ++i) {
            if (i%32==0 && hu::now_ms()>=stop) throw Limit{};
            if (combos[i].mask & mask) continue;
            const double weight = cumulative[opp][i] - (i ? cumulative[opp][i-1] : 0);
            scores[opp] = hu::rank7(combos[i].hand,board);
            const auto s = settle(after,after.button(),after.big_blind(),fees,scores);
            total += weight;
            value += weight*(s.net[hero]+paid);
        }
        if (total<=0) throw Limit{};
        return value/total;
    }
};

// If a call closes betting and can't recover its cost even with the best
// possible hand, eliminate that call only. A legal raise is evaluated separately.
bool dominated(const Betting& s, Fees fees) {
    if (!s.call()) return false;
    Betting after = s;
    const int hero = s.actor;
    after.act(hero,{Kind::Call});
    if (!after.done()) return false;
    Chips top{};
    top[hero] = 1;
    return settle(after,s.button(),s.big_blind(),fees,top).net[hero] < -s.paid[hero];
}

// The enhanced continuation allows a raise after the first bet. Each
// simulated seat prices its own eligible share, with no view of other hands.
int finish(const Ranges& ranges,Betting s, const Sample& sample, int hero, Fees fees, bool rollout, bool multiway) {
    if (!s.live[hero]) return -s.paid[hero];
    std::array<int,4> bets{};
    while (!s.done()) {
        const auto& view=sample.future[s.street][s.actor];
        Action a{Kind::Check};
        if (multiway) {
            const auto quote=ranges.quote(s,view,fees);
            const double edge=quote.share-quote.fair;
            const bool facing=s.call()>0;
            if (facing) a.kind=Kind::Call;
            const auto style=sample.styles[s.actor];
            if (ranges.experiment && s.actor!=ranges.experiment->root_actor)
                ++ranges.experiment->actions[int(style)];
            const double shift=style==ContinuationStyle::Fold ? .085 :
                               style==ContinuationStyle::Call ? -.085 :
                               style==ContinuationStyle::Raise ? -.035 : 0.;
            const double cutoff=quote.price+.035+.09*(view.defend-.5)+shift;
            if (facing && (dominated(s,fees) || quote.share<cutoff)) a.kind=Kind::Fold;
            else if (quote.available && bets[s.street]<2 && s.can_raise()) {
                double aggression=facing ? (edge>.32 ? .47 : edge>.16 ? .12 : .015) :
                    (edge>.25 ? .76 : edge>.08 ? .35 : .09/(s.live.count()-1));
                if (style==ContinuationStyle::Raise) aggression=std::min(.95,1.6*aggression+.07);
                if (style==ContinuationStyle::Call) aggression*=.45;
                if (style==ContinuationStyle::Fold) aggression*=.75;
                if ((facing ? view.react : view.lead)<aggression) {
                    long long to=s.bet[s.actor]+s.call()+
                        (view.sizing<.5 ? 1LL : 2LL)*(s.pot+s.call())/3;
                    a={Kind::Raise,int(std::clamp<long long>(to,s.min_to(),s.max_to()))};
                    ++bets[s.street];
                }
            }
        } else if (s.call()) {
            const double price=double(s.call())/(s.pot+s.call());
            const double threshold=price+0.10+0.04*(s.live.count()-2)+0.12*(view.defend-0.5);
            a.kind=dominated(s,fees) || view.equity<threshold ? Kind::Fold : Kind::Call;
        } else if (rollout && s.can_raise() && !s.bet[s.actor]) {
            const double lead=view.equity>=0.75 ? 0.70 : view.equity>=0.5 ? 0.20 : 0.05;
            if (view.lead<lead) {
                const auto amount=static_cast<int>((view.sizing<0.5 ? 1LL : 2LL)*s.pot/3);
                a={Kind::Raise,std::clamp(amount,s.min_to(),s.max_to())};
            }
        }
        s.act(s.actor,a);
        if (!s.live[hero]) return -s.paid[hero];
    }
    return settle(s,s.button(),s.big_blind(),fees,sample.score).net[hero];
}

std::vector<Action> menu(const Betting& s, Fees fees, int raises, bool root, bool multiway) {
    std::vector<Action> m;
    if (s.call()) m.push_back({Kind::Fold});
    if (!dominated(s,fees)) m.push_back({s.call() ? Kind::Call : Kind::Check});
    if (!s.can_raise() || raises>=(multiway ? 3 : 2)) return m;
    const int low=s.min_to(), high=s.max_to();
    const int target=s.bet[s.actor]+s.call();
    const long long after=static_cast<long long>(s.pot)+s.call();
    auto add = [&](long long to) {
        if (to<low || to>high) return;
        Action a{Kind::Raise,int(to)};
        if (std::find(m.begin(),m.end(),a)==m.end()) m.push_back(a);
    };
    if (multiway && !root && raises==2) {
        // Keep the last re-raise layer narrow, including short jams.
        add(std::clamp<long long>(target+after/2,low,high));
        add(high);
        return m;
    }
    add(low);
    if (multiway && !s.street) {
        if (target>s.big_blind()) {
            add(3LL*target);
            if (root) {
                add(5LL*target/2);
                add(4LL*target);
                // Squeeze sizing accounts for callers and antes.
                add(2LL*target+after/2);
            }
        } else if (root) {
            add(5LL*target/2);
            add(4LL*target);
            add(6LL*target);
        }
    }
    if (multiway && s.street && root) {
        add(target+after/2);
        add(target+3*after/2);
    }
    if (root) {
        if (!s.street && target==s.big_blind()) {
            add(3LL*target);
            add(5LL*target);
        }
        add(target+after/3);
        add(target+2*after/3);
    }
    add(target+after);
    if (fees.mode==FeeMode::Fixed100 && root) {
        for (int size : threshold_raises(s)) add(size);
    } else if (fees.mode==FeeMode::Fixed100 && after<100) {
        // Cheap continuation approximation for one fully matched response.
        const auto cross=target+(100-after+1)/2;
        for (int d=-1;d<=1;++d) add(cross+d);
    }
    add(high);
    return m;
}

std::vector<double> normalized(const std::vector<double>& v) {
    std::vector<double> out(v.size());
    double z=0;
    for (std::size_t i=0;i<v.size();++i) z += out[i]=std::max(v[i],0.0);
    for (auto& x:out) x = z ? x/z : 1.0/v.size();
    return out;
}

// A family-level prior regularizes unvisited branches. In particular, a
// fixed-fee cliff may add 24 distinct sizes without increasing total raise
// probability. All paths still train counterfactual regret on actual net chips.
std::vector<double> seed_policy(const Betting& s, const std::vector<Action>& m, double strength) {
    const int price=s.call(), target=s.bet[s.actor]+price;
    const double pot=s.pot+price;
    const auto mix=prior(strength,price/pot,s.street,int(s.live.count()),
                         target>(s.street ? 0 : s.big_blind()),
                         s.actor==s.button() || (s.actor+1)%max_seats==s.button());
    std::vector<double> p(m.size());
    double sizes=0;
    for (std::size_t j=0;j<m.size();++j) if (m[j].kind==Kind::Raise) {
        const double fraction=(m[j].to-target)/pot;
        const double aim=s.street ? .60 : target>s.big_blind() ? .72 : .47;
        const double gap=(fraction-aim)/.32;
        sizes+=p[j]=1./(1.+gap*gap);
    }
    for (std::size_t j=0;j<m.size();++j) {
        if (m[j].kind==Kind::Fold) p[j]=mix.fold;
        else if (m[j].kind==Kind::Raise) p[j]*=mix.raise/sizes;
        else p[j]=1.-mix.fold-(sizes ? mix.raise : 0.);
    }
    return normalized(p);
}

std::size_t select(const std::vector<double>& p, double u) {
    std::size_t i=0;
    while (i+1<p.size() && u>=p[i]) u-=p[i++];
    return i;
}

bp::Path current_path(const std::vector<PublicAction>& history,int street) {
    bp::Path h{};
    for (const auto& e:history) if (e.street==street) h=h.next(e.action,false);
    return h;
}

Json blueprint(const Betting& s,Fees f,bp::Path path,const Board& board,Hand h,Search params,
               fine::Opening opening) {
    double strength=s.street ? bp::post_value(h,board) : pre_pct(preclass(h),int(s.live.count()));
    auto row=bp::lookup(s,path,strength,f,params.panel);
    const auto match=fine::refine(row,params.model,params.panel,s,path,opening,preclass(h));
    std::vector<std::string> actions;
    std::vector<double> prob;
    const bool exclude=dominated(s,f);
    for (int i=0;i<4;++i) {
        if (row.choice.prior[i]<=0 || (i==1 && exclude)) continue;
        actions.push_back(hu::token(row.choice.moves[i]));
        prob.push_back(row.prob[i]);
    }
    prob=normalized(prob);
    Rng roll(hu::derive(params.seed,1));
    Json out={{"method",params.panel>=0 ? "wpk9_blueprint_v4" : "wpk9_prior_v4"},
            {"actions",actions},{"prob",prob},{"action",actions[select(prob,unit(roll))]},
            {"panel",params.panel},{"cell",row.choice.key},{"training_visits_capped",row.visits},
            {"field",s.live.count()},{"spot",bp::situation(s,path)},{"call_dominated",exclude},
            {"insurance","excluded"},{"limited",false},{"iterations",0}};
    if (params.model) {
        out["refinement"]={{"version",params.model->version},{"format",fine::format},
            {"seed",params.model->seed},{"deals_per_panel",params.model->deals},
            {"source",s.street ? "postflop" : match.visits ? "fine" : match.code ? "coarse" : "unsupported"},
            {"key",match.code},{"visits",match.visits},{"weight",match.weight}};
        if (!s.street) out["refinement"]["class"]=label(preclass(h),0,true);
    }
    return out;
}

// Spread the compact strategy across the expanded menu. Closest legal
// sizes inherit its probability. A residual prior keeps other sizes alive.
std::vector<double> warm(const Betting& s,Fees fees,bp::Path h,double strength,
                         const std::vector<Action>& m,int panel,double compact,
                         const fine::Model* model=nullptr,fine::Opening opening={},int id=-1) {
    auto row=bp::lookup(s,h,s.street ? compact : strength,fees,panel);
    if (model) fine::refine(row,model,panel,s,h,opening,id);
    auto out=seed_policy(s,m,strength);
    for (auto& x:out) x*=.28;
    for (int k=0;k<4;++k) if (row.prob[k]>0) {
        const auto& target=row.choice.moves[k];
        int best=-1;
        for (std::size_t j=0;j<m.size();++j)
            if (m[j].kind==target.kind && (best<0 || std::abs(m[j].to-target.to)<std::abs(m[best].to-target.to)))
                best=int(j);
        if (best>=0) out[best]+=.72*row.prob[k];
    }
    return normalized(out);
}

// Sparse public solves need a usable independent baseline. Pair all candidate
// actions on the SAME joint deal. The enhanced model includes re-raises.
// Use matched random streams across actions for the same seat and bet count.
struct Estimate {
    int count = 0;
    double sum = 0, squares = 0;
    void add(double v) { ++count; sum+=v; squares+=v*v; }
    double mean() const { return sum/count; }
    double error() const {
        return std::sqrt(std::max(0.0, squares/count-mean()*mean())/(count-1));
    }
};

struct Baseline {
    Action choice;
    int samples=0;
    double lift=0;
    int reraises=0;
};

Baseline baseline(const Betting& root, Fees fees, const std::vector<Action>& root_menu,
                  const Ranges& ranges, const Combo& hero, Search params,bp::Path root_path) {
    const int seat=root.actor;
    std::vector<Action> actions;
    for (auto a:root_menu) {
        if (a.kind==Kind::Raise && (a.to-root.bet[seat]-root.call())*2LL >
            (params.multiway ? 3LL : 1LL)*(root.pot+root.call())) continue;
        actions.push_back(a);
    }
    Baseline result{actions.front()};
    if (actions.size()==1) return result;
    Rng random(hu::derive(params.seed,2));
    Rng later(hu::derive(params.seed,3));
    std::vector<Estimate> values(actions.size());
    std::array<double,max_seats> coins{};
    std::array<std::array<double,max_seats>,4> response{};
    for (int i=0;i<128;++i) {
        Sample sample;
        try { sample=ranges.deal(root,random,params.stop_ms,params.rollout ? &later : nullptr,&hero); }
        catch (const Limit&) { break; }
        for (auto& u:coins) u=unit(random);
        if (params.multiway) for (auto& row:response) for (auto& u:row) u=unit(random);
        int reference=0;
        for (std::size_t j=0; j<actions.size(); ++j) {
            Betting s=root;
            s.act(seat,actions[j]);
            int bets=actions[j].kind==Kind::Raise;
            auto line=root_path.next(actions[j],false);
            while (s.live[seat] && !s.done() && s.street==root.street) {
                const int p=s.actor;
                if (params.multiway) {
                    const auto options=menu(s,fees,bets,false,true);
                    const double strength=s.street ? sample.strength[p] : pre_pct(sample.bucket[p],s.live.count());
                    const auto policy=params.research ? warm(s,fees,line,strength,options,params.panel,sample.compact[p]) :
                                                      seed_policy(s,options,strength);
                    auto next=options[select(policy,response[bets][p])];
                    if (next.kind==Kind::Raise && ++bets>=2) ++result.reraises;
                    line=line.next(next,false);
                    s.act(p,next);
                    continue;
                }
                Kind k=Kind::Check;
                if (s.call()) {
                    const double price=double(s.call())/(s.pot+s.call());
                    const double fold=0.04+0.89/(1+std::exp(7*(sample.strength[p]-0.28-price)));
                    k=coins[p]<fold || dominated(s,fees) ? Kind::Fold : Kind::Call;
                }
                s.act(p,{k});
            }
            const int net=finish(ranges,s,sample,seat,fees,params.rollout,params.multiway);
            if (!j) reference=net;
            values[j].add(double(net)-reference);
        }
        ++result.samples;
    }
    // A variance penalty is a selection heuristic, not a safety guarantee.
    if (result.samples>=16) {
        double best=0;
        for (std::size_t j=1;j<actions.size();++j) {
            const auto& v=values[j];
            const double score=v.mean()-(params.multiway ? 1.5 : 1.)*v.error();
            if (score>best) {
                best=score;
                result.choice=actions[j];
                result.lift=v.mean();
            }
        }
    }
    return result;
}

struct Row {
    std::vector<double> sum, delta, squares;
    double weight=0, weight2=0;
    double ess() const { return weight2 ? weight*weight/weight2 : 0.; }
    int visits=0;
};

// Never train on the filter's decision. Audit the original average, then
// require evidence before risking a raise increment larger than the pot.
// Differences are paired against folding/checking on the same deal. Regret
// training is nonstationary, so the dispersion penalty is not a confidence
// interval. The filter is identical for the public export and live row.
std::vector<double> execution(const Betting& root, const std::vector<Action>& menu,
                              const Row& row, Json& audit, bool multiway) {
    auto p=normalized(row.sum);
    if (!multiway) return p;
    audit["raw_prob"]=p;
    auto blocked=Json::array();
    const int price=root.bet[root.actor]+root.call(), after=root.pot+root.call();
    for (std::size_t i=1;i<p.size();++i) {
        if (menu[i].kind!=Kind::Raise || menu[i].to-price<=after) continue;
        const int count=row.weight ? std::max(1,int(row.ess()+1e-8)) : row.visits;
        const double scale=row.weight ? count/row.weight : 1.;
        const Estimate e{count,row.delta[i]*scale,row.squares[i]*scale};
        if (count>=8 && e.mean()>e.error()) continue;
        blocked.push_back({{"action",hu::token(menu[i])},{"mean_vs_first",e.mean()},
                           {"se",e.count>1 ? Json(e.error()) : Json(nullptr)}});
        p.front()+=p[i];
        p[i]=0;
    }
    audit["overbet_guard"]=std::move(blocked);
    // In a well-visited row the time-averaged strategy may still assign
    // most mass to early exploration, even though every paired alternative
    // ended below the legal check/fold. Retain the raw row for evaluation.
    const bool negative=row.visits>=32 && (!row.weight || row.ess()>=24) && p.size()>1 &&
        std::all_of(row.delta.begin()+1,row.delta.end(),[](double d){return d<0;});
    audit["all_negative_guard"]=negative;
    if (negative) {
        std::fill(p.begin(),p.end(),0.);
        p.front()=1.;
    }
    return p;
}

// One street, at most two (legacy) or three additional bets/raises.
// Each public action path identifies its own subgame. Only the acting player's
// own bucket is used at each information set. Runouts enter terminal payoffs only.
class Solver {
    const Betting& root;
    Fees fees;
    Rng rng;
    Rng later;
    const bool rollout, multiway, research;
    const int panel;
    const bp::Path root_path;
    const fine::Model* const model;
    const fine::Opening opening;
    struct Record { std::vector<double> regret; unsigned visits=0; };
    std::unordered_map<std::string,Record> regrets;
    struct Update { Record* record; std::vector<double> change; };
    std::vector<Update> pending;
    const double stop;
    std::uint64_t nodes=0;
    double visit(const Ranges& ranges, const Betting& s, const Sample& deal, int who, int raises, std::string path, bp::Path line) {
        if ((++nodes & 127)==0 && hu::now_ms()>=stop) throw Limit{};
        if (!s.live[who]) return -double(s.paid[who]);
        if (s.done() || s.street != root.street) return finish(ranges,s,deal,who,fees,rollout,multiway);
        const auto actions = path.empty() ? root_menu : menu(s,fees,raises,false,multiway);
        const int seat = s.actor;
        if (multiway && !path.empty() && actions.size()==1) {
            Betting next=s;
            next.act(seat,actions.front());
            return visit(ranges,next,deal,who,raises,path+char(0),line.next(actions.front(),false));
        }
        // The actor remembers its root class. Other players use a smaller
        // response partition, with draw information in the enhanced model.
        const bool responder=seat!=root.actor;
        const int bucket=responder ? deal.response[seat] : deal.bucket[seat];
        const auto key=path+char(bucket);
        const auto found=regrets.find(key);
        auto policy=found==regrets.end() ?
            std::vector<double>(actions.size(),1.0/actions.size()) : normalized(found->second.regret);
        if (multiway && actions.size()>1) {
            const double strength=ranges.prior_strength(responder,bucket,s.live.count());
            // Use the sampled public-root class only, never the caller's
            // private hand. Other seats keep their smaller response buckets.
            const auto base=research ? warm(s,fees,line,strength,actions,panel,ranges.compact_strength(responder,bucket),
                                            path.empty() ? model : nullptr,opening,bucket) :
                                       seed_policy(s,actions,strength);
            const double visits=found==regrets.end() ? 0. : found->second.visits;
            // A few uncontested steals can dominate nominal regret for
            // a deep jam. Shrink such noisy deviations more than small bets.
            double reserve=1.;
            for (std::size_t j=0;j<policy.size();++j) {
                const int amount=actions[j].kind==Kind::Raise ? actions[j].to-s.bet[seat] :
                    actions[j].kind==Kind::Call ? s.call() : 0;
                const double excess=std::max(0.,double(amount)/(s.pot+s.call())-.75);
                policy[j]*=visits/(visits+12.+16.*excess*excess);
                reserve-=policy[j];
            }
            for (std::size_t j=0;j<policy.size();++j) policy[j]+=reserve*base[j];
        }
        const auto child = [&](std::size_t a) {
            Betting next = s;
            next.act(seat,actions[a]);
            return visit(ranges,next,deal,who,raises+(actions[a].kind==Kind::Raise),path+char(a),line.next(actions[a],false));
        };
        if (who!=seat) {
            return child(select(policy,unit(rng)));
        }
        std::vector<double> values(actions.size());
        double expected=0;
        for (std::size_t i=0;i<actions.size();++i) expected+=policy[i]*(values[i]=child(i));
        if (regrets.size()>=160000) throw Limit{};
        if (path.empty()) {
            auto& row=rows[deal.bucket[seat]];
            const double w=research ? deal.weight : 1.;
            if (research) { row.weight+=w; row.weight2+=w*w; }
            row.delta.resize(actions.size());
            if (multiway) row.squares.resize(actions.size());
            for (std::size_t i=0;i<actions.size();++i) {
                const double diff=values[i]-values.front();
                row.delta[i]+=w*diff;
                if (multiway) row.squares[i]+=w*diff*diff;
            }
        }
        auto& r=regrets[key];
        if (r.regret.empty()) r.regret.resize(actions.size());
        for (auto& value : values) value=(value-expected)*deal.weight;
        pending.push_back({&r,std::move(values)});
        // Own reach at this public root is one. No deeper-node averages
        // are exported or reused as a blueprint.
        if (path.empty()) {
            auto& row = rows[deal.bucket[seat]];
            row.sum.resize(actions.size());
            for (std::size_t i=0;i<actions.size();++i) row.sum[i]+=(research ? deal.weight : 1.)*policy[i];
            ++row.visits;
        }
        return expected;
    }
public:
    std::vector<Action> root_menu;
    std::map<int,Row> rows;
    int completed=0;
    Solver(const Betting& s, Fees f, Search p,bp::Path path,fine::Opening first)
        :root(s), fees(f), rng(p.seed), later(hu::derive(p.seed,4)), rollout(p.rollout), multiway(p.multiway),
         research(p.research),panel(p.panel),root_path(path),model(p.model),opening(first),
         stop(p.stop_ms),root_menu(menu(s,f,0,true,p.multiway)) {
        if (!research || !s.can_raise()) return;
        // Add context-specific isolation and squeeze sizes to v3's menu.
        const auto d=bp::options(s,path,.75,f);
        for (int k:{2,3}) if (d.prior[k]>0 && std::find(root_menu.begin(),root_menu.end(),d.moves[k])==root_menu.end())
            root_menu.push_back(d.moves[k]);
    }
    std::size_t size() const { return regrets.size(); }

    void run(const Ranges& ranges, unsigned n) {
        // Update root last. Interrupted cycles cannot leak partial root policies.
        std::array<int,169> strata{};
        std::iota(strata.begin(),strata.end(),0);
        for (unsigned i=0;i<n;++i) {
            int stratum=-1;
            if (ranges.uniform_root()) {
                if (i%169==0) std::shuffle(strata.begin(),strata.end(),rng);
                stratum=strata[i%169];
            }
            const auto draw=ranges.deal(root,rng,stop,rollout ? &later : nullptr,nullptr,stratum);
            for (int j=1;j<=max_seats;++j) {
                const int who=(root.actor+j)%max_seats;
                if (root.live[who] && root.stack[who]) visit(ranges,root,draw,who,0,{},root_path);
            }
            // All traversers used a frozen policy for this deal. In
            // particular, no seat can react to another seat's freshly
            // learned regret for the same hidden cards and future runout.
            for (const auto& u : pending) {
                ++u.record->visits;
                for (std::size_t a=0; a<u.change.size(); ++a) u.record->regret[a]+=u.change[a];
            }
            pending.clear();
            ++completed;
        }
    }
};
// Shadow experiment: heads-up on the river after a check. Enumerate which
// showdown outcomes are possible; never use an opponent's private cards.
// Compare bet/fold vs checking back, retaining bounds for EVERY possible
// response. This diagnostic does not change the search distribution.
Json river_scenarios(const Betting& root, Fees fees, const Board& board,
                     Hand hand, const std::vector<Action>& actions) {
    if (root.street!=3 || root.live.count()!=2 || root.call() || !root.can_raise()) return nullptr;
    Betting check=root;
    const int us=root.actor;
    check.act(us,{Kind::Check});
    if (!check.done()) return nullptr; // first to act
    int them=0;
    while (them==us || !root.live.test(them)) ++them;
    std::uint64_t mask=(1ULL<<hand[0])|(1ULL<<hand[1]);
    for (auto c:board) mask|=1ULL<<c;
    const int own=hu::rank7(hand,board);
    std::array<bool,3> outcomes{};
    for (int a=0;a<52;++a) for (int b=a+1;b<52;++b) {
        if (mask & ((1ULL<<a)|(1ULL<<b))) continue;
        const int rank=hu::rank7({a,b},board);
        outcomes[1+(own>rank)-(own<rank)]=true;
    }
    auto net = [&](const Betting& end,int outcome) {
        Chips score{};
        score[us]=outcome;
        score[them]=1;
        return settle(end,root.button(),root.big_blind(),fees,score).net[us];
    };
    Json rows=Json::array();
    for (auto a:actions) {
        if (a.kind!=Kind::Raise) continue;
        Betting s=root;
        s.act(us,a);
        if (s.done() || s.actor!=them || !s.can_raise()) continue;
        Betting fold=s,call=s,raised=s;
        fold.act(them,{Kind::Fold});
        call.act(them,{Kind::Call});
        raised.act(them,{Kind::Raise,raised.min_to()});
        raised.act(us,{Kind::Fold});
        auto bounds = [&](const Betting& end) {
            int low=std::numeric_limits<int>::max(), high=std::numeric_limits<int>::min();
            for (int i=0;i<3;++i) if (outcomes[i]) {
                const int delta=net(end,i)-net(check,i);
                low=std::min(low,delta);
                high=std::max(high,delta);
            }
            return Json::array({low,high});
        };
        rows.push_back({{"action",hu::token(a)},{"fold",bounds(fold)},
                        {"call",bounds(call)},{"raise",bounds(raised)}});
    }
    return {{"opponent",them},{"rows",std::move(rows)}};
}

Json solve(const Betting& root, Fees fees, const std::vector<PublicAction>& history,
           const Board& board,Hand hero,Search params,bp::Path path,fine::Opening opening,Rollouts* audit) {
    Solver solver(root,fees,params,path,opening);
    auto actions=Json::array();
    for (auto a:solver.root_menu) actions.push_back(hu::token(a));
    Json out{{"method","external_sampling_one_street_v1"},{"actions",actions},
             {"leaf",root.street==3 ? "showdown" : params.rollout ? "rollout" : "checkdown"},{"max_new_raises",2},
             {"insurance","excluded"},{"call_dominated",dominated(root,fees)}};
    if (params.multiway) {
        out["method"]="wpk9_multiway_v3";
        out["leaf"]=root.street==3 ? "showdown" : "multiway";
        out["max_new_raises"]=3;
        out["field"]=root.live.count();
        out["sampling"]=root.street ? "joint" : history.empty() ? "stratified_169" : "weighted_classes";
    }
    if (params.research) {
        out["method"]="wpk9_research_v4";
        out["continuation_proposal"]=root.street==3 ? "terminal" :
            history.empty() ? "uniform" : "conditional_sis";
        out["panel"]=params.panel;
        out["spot"]=bp::situation(root,path);
        out["sampling"]=root.street ? "joint" : "stratified_sis_169";
        out["leaf"]=root.street==3 ? "showdown" : "range_weighted";
    }
    Baseline fallback{Action{root.call() ? Kind::Fold : Kind::Check}};
    int selected=-1;
    bool limited=false;
    try {
        const Ranges ranges(root,history,board,params.stop_ms,params.multiway,params.research,audit);
        if (!params.all_classes) {
            selected = ranges.find(hero).bucket;
            if (root.street==3 && root.live.count()==2 && !root.can_raise() && root.call()) {
                Betting called = root;
                called.act(root.actor,{Kind::Call});
                if (called.done()) {
                    const double delta = ranges.river_call(called,fees,root.actor,root.paid[root.actor],hero,params.stop_ms);
                    out["method"]="river_call_enumeration_ignore_folded_ranges";
                    out["call_minus_fold"]=delta;
                    out["action"]=delta>1e-10 ? "c" : "f";
                    return out;
                }
            }
            // When nobody can act after this call, compare the two real
            // actions directly. Joint sampling retains dead cards, all-in
            // players and all side-pot rights, including on tied boards.
            if (params.multiway && root.street==3 && root.live.count()>2 &&
                root.call() && !root.can_raise()) {
                Betting called=root;
                const int us=root.actor;
                called.act(us,{Kind::Call});
                if (called.done()) {
                    const auto& own=ranges.find(hero);
                    Estimate delta;
                    Rng rng(hu::derive(params.seed,8));
                    const unsigned n=std::clamp(params.iterations,128u,8192u);
                    try {
                        for (unsigned i=0;i<n;++i) {
                            const auto draw=ranges.deal(root,rng,params.stop_ms,nullptr,&own);
                            const auto paid=settle(called,root.button(),root.big_blind(),fees,draw.score);
                            delta.add(paid.net[us]+root.paid[us]);
                        }
                    } catch (const Limit&) { limited=true; }
                    out["method"]="wpk9_joint_river_call_v3";
                    out["joint_samples"]=delta.count;
                    out["limited"]=limited;
                    out["action"]="f";
                    if (delta.count<16) out["fallback"]="insufficient_budget";
                    else {
                        out["joint_call_delta"]=delta.mean();
                        out["joint_call_se"]=delta.error();
                        if (delta.mean()>delta.error()) out["action"]="c";
                    }
                    return out;
                }
            }
            if (hu::now_ms()<params.stop_ms) {
                auto shadow=river_scenarios(root,fees,board,hero,solver.root_menu);
                if (!shadow.is_null()) out["river_scenarios"]=std::move(shadow);
            }
            fallback=baseline(root,fees,solver.root_menu,ranges,ranges.find(hero),params,path);
        }
        try { solver.run(ranges,params.iterations); }
        catch (const Limit&) { limited=true; }
        if (params.research) {
            out["continuation_views"]=ranges.views;
            out["continuation_low_ess"]=ranges.shrunk;
            out["continuation_tempered"]=ranges.tempered;
            out["continuation_fallback"]=ranges.fallback;
            if (ranges.views) {
                out["continuation_mean_ess"]=ranges.ess_total/ranges.views;
                out["continuation_adjusted_ess"]=ranges.adjusted/ranges.views;
            }
        }
    } catch (const Limit&) { limited=true; }
    out["limited"]=limited;
    out["iterations"]=solver.completed;
    out["infosets"]=solver.size();
    if (params.all_classes) {
        auto rows = Json::object();
        for (const auto& [id,row]:solver.rows) {
            if (!row.visits) continue;
            auto mean=row.delta;
            for (auto& x : mean) x/=(params.research ? row.weight : row.visits);
            auto& record=rows[label(id,root.street,params.multiway)];
            record={{"visits",row.visits},{"training_delta_vs_first",mean}};
            if (params.research) record["effective_visits"]=row.ess();
            record["prob"]=execution(root,solver.root_menu,row,record,params.multiway);
        }
        out["rows"]=std::move(rows);
    } else {
        const auto& row = solver.rows[selected];
        out["visits"]=row.visits;
        out["baseline_action"]=hu::token(fallback.choice);
        out["baseline_samples"]=fallback.samples;
        if (params.multiway) {
            if (selected>=0) out["class"]=label(selected,root.street,true);
            out["baseline_reraises"]=fallback.reraises;
        }
        out["baseline_mean_lift"]=fallback.lift;
        if (params.research) out["effective_visits"]=row.ess();
        if (row.visits<32 || (params.research && row.ess()<24) || solver.root_menu.size()==1) {
            out["action"]=hu::token(fallback.choice);
            out["fallback"]=solver.root_menu.size()==1 ? "forced_or_dominated" :
                fallback.samples<16 ? "insufficient_budget" :
                params.multiway ? "paired_multiway" :
                (params.rollout && root.street<3 ? "paired_rollout" : "paired_checkdown");
        } else {
            auto prob=execution(root,solver.root_menu,row,out,params.multiway);
            out["prob"]=prob;
            Rng roll(hu::derive(params.seed,1));
            out["action"]=hu::token(solver.root_menu[select(prob,unit(roll))]);
        }
    }
    return out;
}

// This is a scheduling heuristic, not an estimate of expected profit.
std::string trigger(const Betting& root,Fees fees,double gap) {
    if (!root.street) return "skip_preflop";
    if (root.street==3 && root.live.count()==2 && root.call() && !root.can_raise()) {
        Betting called=root;
        called.act(root.actor,{Kind::Call});
        if (called.done()) return "river_enumeration";
    }
    if (root.live.count()>2) {
        for (int i=0;i<max_seats;++i)
            if (root.live[i] && !root.stack[i]) return "multiway_all_in";
    }
    if (fees.mode==FeeMode::Fixed100 && root.pot<125 &&
        (root.pot+root.call()>=75 || !threshold_raises(root).empty())) return "fee_cliff";
    if (root.pot>=24LL*root.big_blind()) return "large_pot";
    if (gap<.08) return "close_policy";
    return "skip_low_priority";
}

Json context(const Betting& s,const std::vector<PublicAction>& history,const Board& board,Hand hero) {
    int active=0, cover=0, aggressor=-1;
    for (int i=0;i<max_seats;++i) if (s.live[i] && s.stack[i]) {
        ++active;
        if (i!=s.actor) cover=std::max(cover,s.stack[i]+s.bet[i]);
    }
    for (const auto& e:history) if (e.street==s.street-1 && e.action.kind==Kind::Raise) aggressor=e.seat;
    const int effective=std::max(0,std::min(cover,s.max_to())-s.bet[s.actor]-s.call());
    Json out={{"street",s.street},{"active",active},{"live",s.live.count()},
              {"position",(s.actor+9-s.button())%9},{"previous_aggressor",aggressor},
              {"spr",double(effective)/(s.pot+s.call())}};
    if (board.empty()) return out;
    unsigned ranks=0, all=0;
    std::array<unsigned,4> suits{}, held{};
    for (int c:board) {
        ranks|=1u<<(c%13);
        suits[c/13]|=1u<<(c%13);
    }
    all=ranks;
    for (int c:hero) {
        all|=1u<<(c%13);
        held[c/13]|=1u<<(c%13);
    }
    int max_suit=0;
    bool blocker=false, flush_draw=false;
    for (int i=0;i<4;++i) {
        int n=std::popcount(suits[i]);
        max_suit=std::max(max_suit,n);
        blocker|=n>=2 && (held[i]&std::bit_floor(0x1fffu^suits[i]));
        flush_draw|=s.street<3 && held[i] && std::popcount(suits[i]|held[i])==4;
    }
    unsigned gaps=0;
    if (s.street<3) for (int lo=-1;lo<=8;++lo) {
        unsigned run=lo<0 ? 0x100fu : 31u<<lo;
        if (!(run&~all)) { gaps=0; break; }
        if ((run&all&~ranks) && std::has_single_bit(run&~all)) gaps|=run&~all;
    }
    out["texture"]={{"paired",std::popcount(ranks)<int(board.size())},{"max_suit",max_suit},
                    {"flush_draw",flush_draw},{"straight_draw_ranks",std::popcount(gaps)},
                    {"high_suit_blocker",blocker}};
    return out;
}
} // namespace

hu::Json search(const Betting& root, Fees fees, const std::vector<PublicAction>& history,
                const hu::Board& board, hu::Hand hero, Search params) {
    if (root.done()) throw std::invalid_argument("search on closed hand");
    const auto path=current_path(history,root.street);
    fine::Opening opening;
    if (params.model && !root.street)
        for (const auto& e:history) opening=opening.next(e.seat,root.button(),e.action);
    if (params.fast) return blueprint(root,fees,path,board,hero,params,opening);
    if (!params.research || (!params.model && !params.audit && !params.selective &&
                            params.style==ContinuationStyle::Normal))
        return solve(root,fees,history,board,hero,params,path,opening,nullptr);

    Rollouts audit{params.style,params.seed,root.actor};
    Json base, metadata;
    std::string reason="public_solve";
    if (!params.all_classes) {
        base=blueprint(root,fees,path,board,hero,params,opening);
        auto p=base.at("prob").get<std::vector<double>>();
        std::sort(p.rbegin(),p.rend());
        const double gap=p.front()-(p.size()>1 ? p[1] : 0.);
        reason=params.selective ? trigger(root,fees,gap) : "all";
        metadata=context(root,history,board,hero);
        metadata["blueprint_action"]=base.at("action");
        metadata["probability_gap"]=gap;
    }
    const bool run=!reason.starts_with("skip_");
    auto out=run ? solve(root,fees,history,board,hero,params,path,opening,&audit) : base;
    if (params.model) {
        if (!params.all_classes) out["refinement"]=base.at("refinement");
        else out["refinement"]={{"format",fine::format},{"version",params.model->version},
            {"seed",params.model->seed},{"deals_per_panel",params.model->deals},
            {"source",root.street ? "postflop" : "public_root"}};
    }
    if (!params.all_classes) {
        // Below 16 samples even the paired baseline cannot be estimated.
        if (params.selective && out.value("fallback","")=="insufficient_budget")
            out["action"]=base.at("action");
        metadata["changed"]=out.at("action")!=base.at("action");
        metadata["adopted"]=run && !out.contains("fallback");
    }
    metadata["scope"]=params.selective ? "selective" : "all";
    metadata["continuation"]=style_names[int(params.style)];
    metadata["trigger"]=reason;
    metadata["searched"]=run;
    metadata["rollout_actions"]=audit.actions;
    out["experiment"]=std::move(metadata);
    return out;
}
} // namespace multi
