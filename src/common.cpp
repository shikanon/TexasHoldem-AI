#include "hu/decision.hpp"
#include <algorithm>
#include <charconv>
#include <chrono>
#include <numeric>
#ifdef __APPLE__
#include <mach/mach_time.h>
#endif

namespace hu {
double now_ms() {
#ifdef __APPLE__
    static double scale = []{
        mach_timebase_info_data_t tb;
        mach_timebase_info(&tb);
        return 1e-6 * tb.numer / tb.denom;
    }();
    return mach_continuous_time() * scale;
#else
    return std::chrono::duration<double, std::milli>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
#endif
}
Board parse_cards(const std::string& s) {
    if (s.size()%2 || s.size()>10) throw std::invalid_argument("cards such as Kh9h4c expected");
    Board b;
    for (size_t i=0; i<s.size(); i+=2) b.push_back(card(std::string_view(s).substr(i,2)));
    return b;
}
Action parse_action(std::string_view s) {
    if (s=="f" || s=="fold") return {Kind::Fold};
    if (s=="x" || s=="check") return {Kind::Check};
    if (s=="c" || s=="call") return {Kind::Call};
    if (s.size()>1 && s[0]=='r') {
        int n = 0;
        auto end=s.data()+s.size();
        auto [p,ec]=std::from_chars(s.data()+1,end,n);
        if (ec==std::errc{} && p==end && n>0) return {Kind::Raise,n};
    }
    throw std::invalid_argument("action must be f, x, c or r<street total>");
}
std::string token(Action a) {
    switch (a.kind) {
        case Kind::Fold: return "f";
        case Kind::Check: return "x";
        case Kind::Call: return "c";
        case Kind::Raise: return "r"+std::to_string(a.to);
    }
    throw std::invalid_argument("unknown action");
}
Json encode(const State& s) {
    auto actions=Json::array();
    for (auto e:s.history) actions.push_back(token(e.action));
    return {{"button",s.button},{"board",cards(s.board)},{"actions",actions}};
}
void advance(State& s, Action a, const Board& runout) {
    s.act(a);
    int n=s.board_size();
    if (n>int(runout.size())) throw std::invalid_argument("missing public cards for street");
    if (n!=int(s.board.size())) s.reveal({runout.begin(),runout.begin()+n});
}
State decode(const Json& j) {
    if (!j.is_object() || (j.contains("button") &&
        (!j["button"].is_number_integer() || (j["button"]!=0 && j["button"]!=1))))
        throw std::invalid_argument("button must be integer 0 or 1");
    State s=State::start(j.value("button",0));
    auto b=parse_cards(j.value("board",""));
    if (j.contains("actions")) {
        const auto& a=j.at("actions");
        if (!a.is_array() || a.size()>256) throw std::invalid_argument("bad action list");
        for (auto& t:a) advance(s,parse_action(t.get<std::string>()),b);
    }
    s.reveal(b);
    return s;
}
Json encode(const Dist& d) {
    auto a=Json::array();
    for (auto x:d) a.push_back({token(x.action),x.prob});
    return a;
}
void check_policy(const State& s, const Dist& d) {
    if (d.empty() || d.size()>32) throw std::invalid_argument("invalid distribution size");
    double z=0;
    for (size_t i=0; i<d.size(); ++i) {
        const auto& [a,p]=d[i];
        if (!s.legal(a) || !std::isfinite(p) || p<0) throw std::invalid_argument("illegal policy");
        for (size_t k=0; k<i; ++k)
            if (d[k].action==a) throw std::invalid_argument("duplicate policy action");
        z+=p;
    }
    if (std::abs(z-1)>1e-6) throw std::invalid_argument("policy is not normalized");
}
Dist distribution(const Json& j,const State& s) {
    Dist d;
    for (const auto& x:j)
        d.push_back({parse_action(x.at(0).get<std::string>()),x.at(1).get<double>()});
    check_policy(s,d);
    return d;
}
Action sample(const Dist& d, Rng& rng) {
    // 53 high bits give the same [0,1) stream on libc++ and libstdc++.
    double u=double(rng()>>11)*0x1p-53;
    for (auto x:d) if ((u-=x.prob)<0) return x.action;
    for (auto it=d.rbegin(); it!=d.rend(); ++it) if (it->prob>0) return it->action;
    throw std::logic_error("empty distribution");
}
std::uint64_t derive(std::uint64_t seed, std::uint64_t stream) {
    auto x=seed+0x9e3779b97f4a7c15ULL*(stream+1);
    x=(x^(x>>30))*0xbf58476d1ce4e5b9ULL;
    x=(x^(x>>27))*0x94d049bb133111ebULL;
    return x^(x>>31);
}
Json Decision::json() const {
    auto j=stats;
    j["action"]=token(action);
    j["policy"]=encode(policy);
    return j;
}
}
