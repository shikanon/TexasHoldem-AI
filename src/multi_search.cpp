#include "multi/search.hpp"
#include "multi/threshold.hpp"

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
    int bucket;
};

double unit(Rng& rng) { return double(rng() >> 11) * 0x1p-53; }
int preclass(Hand h) {
    const int hi = std::max(h[0]%13,h[1]%13), lo = std::min(h[0]%13,h[1]%13);
    return h[0]/13 == h[1]/13 ? 13*hi + lo : 13*lo + hi;
}

std::string label(int id, int street) {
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

struct Sample {
    Chips score{}, bucket{};
    std::array<double,max_seats> strength{};
    struct Future { double equity, lead, defend, sizing; };
    std::array<std::array<Future,max_seats>,4> future{};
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
public:
    Ranges(const Betting& root, const std::vector<PublicAction>& events, const Board& known,
           double stop) : board(known) {
        for (int card : known) board_mask |= 1ULL << card;
        std::array<std::array<double,52*52>,4> tables{};
        for (int st=0; st<=root.street; ++st) {
            percentiles(tables[st], Board(known.begin(),known.begin()+(st?st+2:0)));
            if (hu::now_ms()>=stop) throw Limit{};
        }
        for (int a=0; a<52; ++a) for (int b=a+1; b<52; ++b) {
            const auto mask = (1ULL<<a)|(1ULL<<b);
            if (mask & board_mask) continue;
            Combo c{{a,b},mask,{},0};
            for (int st=0;st<=root.street;++st) c.strength[st] = tables[st][52*a+b];
            c.bucket = root.street ? int(c.strength[root.street]*32) : preclass(c.hand);
            combos.push_back(c);
        }
        for (int seat=0; seat<max_seats; ++seat) {
            auto& weights = cumulative[seat];
            weights.resize(combos.size());
            for (const auto& e : events) if (e.seat==seat) {
                if (hu::now_ms()>=stop) throw Limit{};
                for (std::size_t i=0; i<combos.size(); ++i)
                    weights[i] += std::log(likelihood(e,combos[i].strength[e.street]));
            }
            const auto max_log = *std::max_element(weights.begin(),weights.end());
            double sum = 0;
            for (auto& w : weights) w = sum += std::exp(w-max_log);
            for (auto& w : weights) w /= sum;
        }
    }
    const Combo& find(Hand h) const {
        std::sort(h.begin(),h.end());
        for (const auto& c : combos) if (c.hand == h) return c;
        throw std::invalid_argument("unavailable hand");
    }

    Sample deal(const Betting& root, Rng& rng, double stop, Rng* rollout, const Combo* hero=nullptr) const {
        // Restart the entire draw after ANY collision. Redrawing just the last
        // player would skew the earlier seats. Folded seats retain dead cards.
        std::array<const Combo*,max_seats> draw{};
        std::uint64_t mask;
        for (int attempt=0;;++attempt) {
            if (attempt%32==0 && hu::now_ms()>=stop) throw Limit{};
            mask = board_mask;
            if (hero) {
                draw[root.actor]=hero;
                mask |= hero->mask;
            }
            int i=0;
            for (; i<max_seats; ++i) {
                if (hero && i==root.actor) continue;
                const auto& w = cumulative[i];
                draw[i] = &combos[std::upper_bound(w.begin(),w.end(),unit(rng))-w.begin()];
                if (draw[i]->mask & mask) break;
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
        for (int i=0;i<max_seats;++i) if (root.live[i]) {
            result.bucket[i] = draw[i]->bucket;
            result.score[i] = hu::rank7(draw[i]->hand,run);
            result.strength[i] = draw[i]->strength[root.street];
            if (rollout && root.stack[i]) {
                for (int st=root.street+1;st<=3;++st)
                    result.future[st][i]=future_view(draw[i]->hand,Board(run.begin(),run.begin()+st+2),*rollout);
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

// One opening bet at most on each subsequent street, then calls or folds.
// A continuation model for sensitivity studies, not a full multi-street solve.
int finish(Betting s, const Sample& sample, int hero, Fees fees, bool rollout) {
    while (!s.done()) {
        const auto& view=sample.future[s.street][s.actor];
        Action a{Kind::Check};
        if (s.call()) {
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

std::vector<Action> menu(const Betting& s, Fees fees, int raises, bool root) {
    std::vector<Action> m;
    if (s.call()) m.push_back({Kind::Fold});
    if (!dominated(s,fees)) m.push_back({s.call() ? Kind::Call : Kind::Check});
    if (!s.can_raise() || raises>=2) return m;
    const int low=s.min_to(), high=s.max_to();
    const int target=s.bet[s.actor]+s.call();
    const long long after=static_cast<long long>(s.pot)+s.call();
    auto add = [&](long long to) {
        if (to<low || to>high) return;
        Action a{Kind::Raise,int(to)};
        if (std::find(m.begin(),m.end(),a)==m.end()) m.push_back(a);
    };
    add(low);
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

// Sparse public solves need a usable independent baseline. Pair all candidate
// actions on the SAME joint deal. This street only models folds and calls,
// then the selected continuation. It cannot estimate re-raise risk. Bound new raises to
// half a pot and keep the minimum legal size if affordable.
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
};

Baseline baseline(const Betting& root, Fees fees, const std::vector<Action>& menu,
                  const Ranges& ranges, const Combo& hero, Search params) {
    const int seat=root.actor;
    std::vector<Action> actions;
    for (auto a:menu) {
        if (a.kind==Kind::Raise &&
            (a.to-root.bet[seat]-root.call())*2LL > root.pot+root.call()) continue;
        actions.push_back(a);
    }
    Baseline result{actions.front()};
    if (actions.size()==1) return result;
    Rng random(hu::derive(params.seed,2));
    Rng later(hu::derive(params.seed,3));
    std::vector<Estimate> values(actions.size());
    std::array<double,max_seats> coins{};
    for (int i=0;i<128;++i) {
        Sample sample;
        try { sample=ranges.deal(root,random,params.stop_ms,params.rollout ? &later : nullptr,&hero); }
        catch (const Limit&) { break; }
        for (auto& u:coins) u=unit(random);
        int reference=0;
        for (std::size_t j=0; j<actions.size(); ++j) {
            Betting s=root;
            s.act(seat,actions[j]);
            while (!s.done() && s.street==root.street) {
                const int p=s.actor;
                Kind k=Kind::Check;
                if (s.call()) {
                    const double price=double(s.call())/(s.pot+s.call());
                    const double fold=0.04+0.89/(1+std::exp(7*(sample.strength[p]-0.28-price)));
                    k=coins[p]<fold || dominated(s,fees) ? Kind::Fold : Kind::Call;
                }
                s.act(p,{k});
            }
            const int net=finish(s,sample,seat,fees,params.rollout);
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
            if (v.mean()-v.error()>best) {
                best=v.mean()-v.error();
                result.choice=actions[j];
                result.lift=v.mean();
            }
        }
    }
    return result;
}

struct Row {
    std::vector<double> sum, delta;
    int visits=0;
};

// One street, at most two additional bets/raises, then selected continuation.
// Each public action path identifies its own subgame. Only the acting player's
// own bucket is used at each information set. Runouts enter terminal payoffs only.
class Solver {
    const Betting& root;
    Fees fees;
    Rng rng;
    Rng later;
    const bool rollout;
    std::unordered_map<std::string,std::vector<double>> regrets;
    struct Update { std::vector<double>* regret; std::vector<double> change; };
    std::vector<Update> pending;
    const double stop;
    std::uint64_t nodes=0;
    double visit(const Betting& s, const Sample& deal, int who, int raises, std::string path) {
        if ((++nodes & 127)==0 && hu::now_ms()>=stop) throw Limit{};
        if (!s.live[who]) return -double(s.paid[who]);
        if (s.done() || s.street != root.street) return finish(s,deal,who,fees,rollout);
        const auto actions = path.empty() ? root_menu : menu(s,fees,raises,false);
        const int seat = s.actor;
        // Keep all 169 preflop classes at the root, coarsen the response
        // tree by public hand-strength percentile to reduce sparse entries.
        const auto key = path + char(seat==root.actor ? deal.bucket[seat] :
                                    int(deal.strength[seat]*16));
        // Sampled non-traverser nodes need no persistent state on their
        // first visit. This matters on sparse multiway paths.
        const auto found=regrets.find(key);
        const auto policy = found==regrets.end() ?
            std::vector<double>(actions.size(),1.0/actions.size()) : normalized(found->second);
        const auto child = [&](std::size_t a) {
            Betting next = s;
            next.act(seat,actions[a]);
            return visit(next,deal,who,raises+(actions[a].kind==Kind::Raise),path+char(a));
        };
        if (who!=seat) {
            double u = unit(rng);
            std::size_t i=0;
            while (i+1<policy.size() && u>=policy[i]) u-=policy[i++];
            return child(i);
        }
        std::vector<double> values(actions.size());
        double expected=0;
        for (std::size_t i=0;i<actions.size();++i) expected+=policy[i]*(values[i]=child(i));
        if (regrets.size()>=160000) throw Limit{};
        if (path.empty()) {
            auto& row=rows[deal.bucket[seat]];
            row.delta.resize(actions.size());
            for (std::size_t i=0;i<actions.size();++i) row.delta[i]+=values[i]-values.front();
        }
        auto& r = regrets.try_emplace(key,actions.size(),0.0).first->second;
        for (auto& value : values) value -= expected;
        pending.push_back({&r,std::move(values)});
        // Own reach at this public root is one. No deeper-node averages
        // are exported or reused as a blueprint.
        if (path.empty()) {
            auto& row = rows[deal.bucket[seat]];
            row.sum.resize(actions.size());
            for (std::size_t i=0;i<actions.size();++i) row.sum[i]+=policy[i];
            ++row.visits;
        }
        return expected;
    }
public:
    std::vector<Action> root_menu;
    std::map<int,Row> rows;
    int completed=0;
    Solver(const Betting& s, Fees f, Search p)
        :root(s), fees(f), rng(p.seed), later(hu::derive(p.seed,4)), rollout(p.rollout),
         stop(p.stop_ms), root_menu(menu(s,f,0,true)) {}
    std::size_t size() const { return regrets.size(); }

    void run(const Ranges& ranges, unsigned n) {
        // Update root last. Interrupted cycles cannot leak partial root policies.
        for (unsigned i=0;i<n;++i) {
            const auto draw = ranges.deal(root,rng,stop,rollout ? &later : nullptr);
            for (int j=1;j<=max_seats;++j) {
                const int who=(root.actor+j)%max_seats;
                if (root.live[who] && root.stack[who]) visit(root,draw,who,0,{});
            }
            // All traversers used a frozen policy for this deal. In
            // particular, no seat can react to another seat's freshly
            // learned regret for the same hidden cards and future runout.
            for (const auto& u : pending)
                for (std::size_t a=0; a<u.change.size(); ++a) (*u.regret)[a]+=u.change[a];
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
} // namespace

hu::Json search(const Betting& root, Fees fees, const std::vector<PublicAction>& history,
                const hu::Board& board, hu::Hand hero, Search params) {
    if (root.done()) throw std::invalid_argument("search on closed hand");
    Solver solver(root,fees,params);
    auto actions=Json::array();
    for (auto a:solver.root_menu) actions.push_back(hu::token(a));
    Json out{{"method","external_sampling_one_street_v1"},{"actions",actions},
             {"leaf",root.street==3 ? "showdown" : params.rollout ? "rollout" : "checkdown"},{"max_new_raises",2},
             {"insurance","excluded"},{"call_dominated",dominated(root,fees)}};
    Baseline fallback{Action{root.call() ? Kind::Fold : Kind::Check}};
    int selected=-1;
    bool limited=false;
    try {
        const Ranges ranges(root,history,board,params.stop_ms);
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
            if (hu::now_ms()<params.stop_ms) {
                auto shadow=river_scenarios(root,fees,board,hero,solver.root_menu);
                if (!shadow.is_null()) out["river_scenarios"]=std::move(shadow);
            }
            fallback=baseline(root,fees,solver.root_menu,ranges,ranges.find(hero),params);
        }
        solver.run(ranges,params.iterations);
    } catch (const Limit&) { limited=true; }
    out["limited"]=limited;
    out["iterations"]=solver.completed;
    out["infosets"]=solver.size();
    if (params.all_classes) {
        auto rows = Json::object();
        for (const auto& [id,row]:solver.rows) {
            if (!row.visits) continue;
            auto mean=row.delta;
            for (auto& x : mean) x/=row.visits;
            rows[label(id,root.street)]={{"visits",row.visits},{"prob",normalized(row.sum)},
                                         {"training_delta_vs_first",mean}};
        }
        out["rows"]=std::move(rows);
    } else {
        const auto& row = solver.rows[selected];
        out["visits"]=row.visits;
        out["baseline_action"]=hu::token(fallback.choice);
        out["baseline_samples"]=fallback.samples;
        out["baseline_mean_lift"]=fallback.lift;
        if (row.visits<32 || solver.root_menu.size()==1) {
            out["action"]=hu::token(fallback.choice);
            out["fallback"]=solver.root_menu.size()==1 ? "forced_or_dominated" :
                fallback.samples<16 ? "insufficient_budget" :
                (params.rollout && root.street<3 ? "paired_rollout" : "paired_checkdown");
        } else {
            auto prob = normalized(row.sum);
            out["prob"]=prob;
            Rng roll(hu::derive(params.seed,1));
            double u = unit(roll);
            std::size_t i=0;
            while (i+1<prob.size() && u>=prob[i]) u-=prob[i++];
            out["action"]=hu::token(solver.root_menu[i]);
        }
    }
    return out;
}
} // namespace multi
