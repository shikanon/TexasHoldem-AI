#include "hu/decision.hpp"
#include "hu/range.hpp"
#include "hu/search_memory.hpp"
#include "hu/river.hpp"
#include "hu/solver.hpp"
#include "hu/river_strategy.hpp"
#include "hu/multi_range.hpp"

#include <algorithm>
#include <cerrno>
#include <csignal>
#include <cstring>
#include <functional>
#include <fcntl.h>
#include <iostream>
#include <list>
#include <future>
#include <atomic>
#include <map>
#include <poll.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#ifdef __APPLE__
#include <dispatch/dispatch.h>
#include <libproc.h>
#include <sys/sysctl.h>
static_assert(DISPATCH_MEMORYPRESSURE_NORMAL==1 && DISPATCH_MEMORYPRESSURE_WARN==2 &&
              DISPATCH_MEMORYPRESSURE_CRITICAL==4);
#endif

extern char** environ;
namespace hu {
#ifdef HU_TEST_MEMORY
namespace memory { Level test_pressure(Level actual); }
#endif
namespace {
bool valid_mode(const std::string& mode) {
    return mode=="base" || mode=="shadow" || mode=="river" || mode=="hybrid" || mode=="defense" || mode=="plan" || mode=="robust" || mode=="multi";
}
bool facing_river_jam(const State& s) {
    return (s.initial==10000 || s.initial==20000) && s.street==3 && !s.terminal && s.call()>0 &&
           !s.stack[1-s.actor] && !s.history.empty() && s.history.back().street==3 &&
           s.history.back().action.kind==Kind::Raise;
}
Json risk_metrics(const DefenseRisk& r) {
    return {{"br_chips",r.br_chips},{"jam_chips",r.jam_chips},{"fold_prob",r.fold_prob}};
}

long footprint(pid_t pid) {
#ifdef __APPLE__
    rusage_info_v4 info{};
    for (int attempt=0;attempt<2;++attempt)
        if (proc_pid_rusage(pid,RUSAGE_INFO_V4,reinterpret_cast<rusage_info_t*>(&info))==0)
            return long((info.ri_phys_footprint+((1<<20)-1))>>20);
    return -1;
#else
    (void)pid;
    return 0;
#endif
}
memory::Level host_pressure() {
#ifdef __APPLE__
    int level=0;
    size_t len=sizeof(level);
    if (!sysctlbyname("kern.memorystatus_vm_pressure_level",&level,&len,nullptr,0) && len==sizeof(level))
        return memory::level(level);
    return memory::Level::unknown;
#else
    return memory::Level::normal;
#endif
}
memory::Level pressure() {
#ifdef HU_TEST_MEMORY
    return memory::test_pressure(host_pressure());
#else
    return host_pressure();
#endif
}

// Bounded, length-prefixed messages. No descriptor is inherited by another
// worker. Invalid, truncated or late messages invalidate the entire channel.
constexpr uint32_t frame_limit=2<<20;
using Watch = std::function<void()>;
void transfer(int fd,void *buf,size_t n,bool writing,double end,const Watch& watch={}) {
    auto p=static_cast<char*>(buf);
    while (n) {
        if (end>0) {
            if (watch) watch();
            const double left=end-now_ms();
            if (left<=0) throw std::runtime_error("deadline");
            pollfd f{fd,short(writing?POLLOUT:POLLIN),0};
            // During search, check the whole process tree even when a worker
            // is busy in ONNX or the solver and has not begun replying.
            int ready=poll(&f,1,int(std::ceil(watch ? std::min(25.,left) : left)));
            if (ready<0 && errno==EINTR) continue;
            if (ready<0) throw std::runtime_error("poll failed");
            if (!ready) continue;
        }
        ssize_t m=writing?write(fd,p,n):read(fd,p,n);
        if (m<0 && (errno==EINTR || errno==EAGAIN)) continue;
        if (m<=0) throw std::runtime_error("worker disconnected");
        p+=m;
        n-=m;
    }
}
void send_frame(int fd,const Json& obj,double end,const Watch& watch={}) {
    auto data=Json::to_msgpack(obj);
    if (data.size()>frame_limit) throw std::runtime_error("oversized request");
    auto n=uint32_t(data.size());
    transfer(fd,&n,sizeof(n),true,end,watch);
    transfer(fd,data.data(),n,true,end,watch);
}
Json receive(int fd,double end,const Watch& watch={}) {
    uint32_t n;
    transfer(fd,&n,sizeof(n),false,end,watch);
    if (!n || n>frame_limit) throw std::runtime_error("bad response size");
    std::vector<uint8_t> data(n);
    transfer(fd,data.data(),n,false,end,watch);
    return Json::from_msgpack(data);
}

struct Process {
    Config cfg;
    bool search;
    bool group=false;
    int fd=-1;
    pid_t pid=-1,stopping=-1;
    uint64_t sequence=0;
    Process(const Config& c,bool is_search):cfg(c),search(is_search) {}
    Process(const Process&)=delete;
    ~Process() {
        stop();
        // A controller can be replaced mid-session. Bound the synchronous
        // wait even when the kernel is slow to finish terminating a child.
        const double until=now_ms()+25;
        while (stopping>0 && now_ms()<until) {
            usleep(1000);
            stop();
        }
        if (stopping>0) {
            try {
                std::thread([child=stopping] {
                    while (waitpid(child,nullptr,0)<0 && errno==EINTR) {}
                }).detach();
            } catch (const std::system_error&) { stop(); }
        }
    }
    void stop() {
        if (fd>=0) close(fd);
        fd=-1;
        if (pid>0) {
            if (group) {
                if (kill(-pid,SIGKILL)<0) kill(pid,SIGKILL);
            } else kill(pid,SIGKILL);
            stopping=pid;
            pid=-1;
        }
        if (stopping>0) {
            const auto reaped=waitpid(stopping,nullptr,WNOHANG);
            if (reaped==stopping || (reaped<0 && errno==ECHILD)) stopping=-1;
        }
    }
    void start(double end) {
        if (fd>=0) return;
        stop();
        // The previous request already returned. On immediate replay, allow
        // a bounded grace period for the OS to reap the previous process
        // before opening a new tree. This time counts against this request.
        const double until=std::min(end-30,now_ms()+75);
        while (stopping>0 && now_ms()<until) {
            usleep(1000);
            stop();
        }
        if (stopping>0) throw std::runtime_error("worker stopping");
        int pair[2];
        if (socketpair(AF_UNIX,SOCK_STREAM,0,pair)<0)
            throw std::runtime_error("cannot create worker channel");
        posix_spawn_file_actions_t io;
        posix_spawn_file_actions_init(&io);
        posix_spawn_file_actions_adddup2(&io,pair[1],STDIN_FILENO);
        posix_spawn_file_actions_adddup2(&io,pair[1],STDOUT_FILENO);
        posix_spawn_file_actions_addclose(&io,pair[0]);
        posix_spawn_file_actions_addclose(&io,pair[1]);
        fcntl(pair[0],F_SETFD,FD_CLOEXEC);
        fcntl(pair[0],F_SETFL,O_NONBLOCK);
        std::string mode=group?"controller":(search?"search":"base");
        auto threads=std::to_string(cfg.threads);
        char* args[]={cfg.executable.data(),const_cast<char*>("--worker"),mode.data(),
                      cfg.model.data(),threads.data(),nullptr};
        pid_t child;
        posix_spawnattr_t attr;
        posix_spawnattr_init(&attr);
        if (group) {
            posix_spawnattr_setflags(&attr,POSIX_SPAWN_SETPGROUP);
            posix_spawnattr_setpgroup(&attr,0);
        }
        int err=posix_spawn(&child,cfg.executable.c_str(),&io,&attr,args,environ);
        posix_spawnattr_destroy(&attr);
        posix_spawn_file_actions_destroy(&io);
        close(pair[1]);
        if (err) { close(pair[0]); throw std::runtime_error(std::strerror(err)); }
        pid=child;
        fd=pair[0];
    }
    Json request(Json j,double end,const Watch& watch={}) {
        try {
            start(end);
            j["sequence"]=++sequence;
            send_frame(fd,j,end,watch);
            auto r=receive(fd,end,watch);
            if (watch) watch();
            if (now_ms()>=end) throw std::runtime_error("deadline");
            if (r.at("sequence")!=sequence) throw std::runtime_error("stale worker response");
            if (r.contains("error")) throw std::runtime_error(r["error"].get<std::string>());
            return r.at("result");
        } catch (...) { stop(); throw; }
    }
};

Json pack(const State& s,const PolicyTable& table) {
    auto rows=Json::array();
    if (table.size()!=1326) throw std::runtime_error("incomplete root table");
    for (int i=0;i<1326;++i) {
        if (!blocked(hand_of(i),s.board)) check_policy(s,table[i]);
        rows.push_back(encode(table[i]));
    }
    return rows;
}
PolicyTable unpack(const State& s,const Json& rows) {
    if (rows.size()!=1326) throw std::invalid_argument("bad root table dimensions");
    PolicyTable t(1326);
    for (int i=0;i<1326;++i) {
        if (!blocked(hand_of(i),s.board)) t[i]=distribution(rows[i],s);
        else if (!rows[i].empty()) throw std::invalid_argument("blocked hand in root policy");
    }
    return t;
}
// Immutable tables can be referenced by the current solve even if evicted.
// Public prefixes recur across hands. A small, separate preflop LRU prevents
// one long board-specific history from pushing out those reusable prefixes.
struct Entry { State s; std::shared_ptr<const PolicyTable> table; };
struct Search {
    River& model;
    int threads;
    std::list<Entry> preflop,postflop;
    PlanSession session;
    State prior_root;
    int prior_defender=-1;
    Ranges prior_ranges{};
    Json prior_stats;
    Search(River& net,const Config& cfg):model(net),threads(cfg.threads) {}
    Json search(const State& s,const Json& data) {
        double start=now_ms(),end=data.at("deadline").get<double>();
        const bool defense=data.value("defense",false);
        const bool plan=data.value("plan",false);
        const bool robust=data.value("robust",false);
        const bool multi=data.value("multi",false);
        if (multi && !robust) throw std::invalid_argument("multi requires robust mode");
        if (robust && !plan) throw std::invalid_argument("expected robust public plan");
        if (plan && (defense || s.street!=3))
            throw std::invalid_argument("plan requires a live river");
        if (defense && !facing_river_jam(s))
            throw std::invalid_argument("defense requires river all-in");
        const auto settings=memory::limits(pressure(),threads);
        auto trim=[&] {
            while (preflop.size()>settings.preflop) preflop.pop_back();
            while (postflop.size()>settings.postflop) postflop.pop_back();
        };
        trim();
        if (!settings.lanes) return {{"status","memory_pressure"},{"memory_reason","critical"}};
        State p=State::start(s.button,s.initial);
        Ranges ranges;
        for (auto& r:ranges) r.fill(1);
        const auto& committed=data.at("committed");
        std::vector<Entry> work;
        std::vector<size_t> missing;
        int hits=0;
        bool approx=false;
        auto enqueue=[&](const State& state,bool prefix) {
            auto key=std::to_string(state.history.size());
            work.push_back({state,{}});
            auto& row=work.back().table;
            if (prefix && committed.contains(key))
                row=std::make_shared<PolicyTable>(unpack(state,committed.at(key)));
            else {
                auto& cache=state.street==0 ? preflop : postflop;
                auto it=std::find_if(cache.begin(),cache.end(),[&](const Entry& x){return x.s==state;});
                if (it==cache.end()) missing.push_back(work.size()-1);
                else {
                    ++hits;
                    row=it->table;
                    cache.splice(cache.begin(),cache,it);
                }
            }
        };
        // A jam is one possible attack at the parent, not evidence that the
        // attacker used our own network to select the hands that jam.
        auto prefix=s.history.size()-std::size_t(defense);
        // All on-river actions belong to a single public plan. In particular,
        // an opponent's river bet is not used to narrow their starting range.
        if (plan) {
            while (prefix && s.history[prefix-1].street==3) --prefix;
            if (committed.empty() || session.robust()!=robust) session=PlanSession(robust);
        }
        for (std::size_t i=0;i<prefix;++i) {
            enqueue(p,true);
            advance(p,s.history[i].action,s.board);
        }
        if (defense || plan) {
            if (defense && !first_river_decision(p)) return {{"status","prior_river_action"}};
            // The River raise menu depends only on the public history. Reject an
            // off-menu amount before running up to 1,326 combinations per node.
            // Use a canonical unblocked hand, never the actual private cards.
            for (auto i:missing) {
                auto a = s.history[i].action;
                if (a.kind!=Kind::Raise) continue;
                const State& q=work[i].s;
                int j=0;
                while(blocked(hand_of(j),q.board)) ++j;
                bool off=false;
                likelihood(model.predict(q,hand_of(j)),a,off);
                if (off && !multi) return {{"status","approximate_history"},{"approximate",true}};
            }
        }
        const bool direct_jam=robust && s.history.size()==prefix+1 && facing_river_jam(s);
        if (direct_jam) enqueue(p,false);
        if (defense) {
            enqueue(s,false); // unmodified response, for the comparison
            if (!p.call()) {
                State checked=p;
                checked.act({Kind::Check});
                if (!checked.terminal) enqueue(checked,false);
            }
        }
        // Longest prefixes first. Commit only complete tables, never partial
        // ranges; a late reply is discarded by the parent process.
        const auto lanes=std::min(missing.size(),size_t(settings.lanes));
        if (!missing.empty()) {
            std::reverse(missing.begin(),missing.end());
            std::atomic<size_t> cursor{0};
            // CPU Session::Run supports concurrent calls. Inputs, outputs,
            // work slots and temporary observation buffers are per call.
            auto fill=[&]() {
                for (;;) {
                    size_t i=cursor++;
                    if (i>=missing.size() || now_ms()>=end-100) return;
                    auto& entry=work[missing[i]];
                    auto table=model.predict_all(entry.s,settings.batch,[end]{return now_ms()>=end-100;});
                    if (table.empty()) return;
                    entry.table=std::make_shared<PolicyTable>(std::move(table));
                }
            };
            std::vector<std::future<void>> jobs;
            for (size_t i=1;i<lanes;++i)
                jobs.emplace_back(std::async(std::launch::async,fill));
            fill();
            for (auto& f:jobs) f.get();
        }
        for (std::size_t i=0;i<work.size();++i) {
            auto& entry=work[i];
            if (!entry.table)
                return {{"status","range_budget"},{"hits",hits},{"range_ms",now_ms()-start}};
            if (i<prefix && !multi)
                approx |= condition(ranges[entry.s.actor],entry.s,*entry.table,s.history[i].action);
        }
        for (auto i:missing) {
            auto& cache=work[i].s.street==0 ? preflop : postflop;
            cache.push_front(work[i]);
        }
        trim();
        std::unique_ptr<RiverPlan> prepared;
        if (multi) {
            // Only reuse a public computation for the same seat and root.
            // No private cards or observed river action enter these priors.
            if (prior_defender!=s.actor || prior_root!=p) {
                MultiRange mr;
                try {
                    for (size_t i=0;i<prefix;++i)
                        mr.observe(work[i].s,*work[i].table,s.history[i].action);
                    prepared=std::make_unique<RiverPlan>();
                    ranges=mr.finish(p,s.actor,int(end-now_ms()-25),prepared.get());
                } catch (const std::invalid_argument&) {
                    return {{"status","unsupported_history"},{"approximate",true}};
                } catch (const std::runtime_error&) {
                    return {{"status","multi_incomplete"},{"approximate",mr.off_count>0}};
                }
                prior_stats={{"multi_used",mr.selected},{"multi_delta_pct",mr.delta_pct},
                             {"multi_off",mr.off_count}};
                prior_root=p;
                prior_defender=s.actor;
                prior_ranges=ranges;
            } else ranges=prior_ranges;
            approx=prior_stats.at("multi_off")==1;
        } else for (auto& r:ranges) normalize(r,s.board);
        double t=now_ms();
        if (plan) {
            Json response={{"range_ms",t-start},{"hits",hits},{"approximate",approx},
                {"search_lanes",lanes},{"batch_size",settings.batch},{"river_event",prefix}};
            if (multi) response.update(prior_stats);
            else if (approx) {
                response["status"]="approximate_history";
                return response;
            }
            if (direct_jam) session.set_opening(*work.at(prefix).table);
            const auto* policy=session.choose(p,ranges,s,int(end-t),prepared.get());
            if (robust) {
                const auto g=session.guard();
                response.update({{"opening_guard",direct_jam},{"guard_mix",g.mix},
                    {"guard_bound_pct",g.bound_pct},{"guard_stress_pct",g.stress_pct}});
            }
            response.update({{"status",session.status},{"solve_ms",now_ms()-t},
                {"iterations",session.iterations},{"gap_pct",session.gap_pct},
                {"gap_scope",session.locked?"locked_river_root":"river_root"},
                {"extended",session.extended},{"locked",session.locked},
                {"plan_solves",session.solves},{"plan_reused",session.reused}});
            if (!policy) return response;
            // A worker may be restarted between two decisions. A recovered
            // plan is usable only if every previously played table agrees.
            State previous=p;
            std::vector<int> path;
            for (size_t i=prefix;i<s.history.size();++i) {
                auto key=std::to_string(i);
                if (committed.contains(key)) {
                    auto* prior=session.table(path);
                    if (!prior || pack(previous,*prior)!=committed.at(key))
                        throw std::runtime_error("reconstructed river policy changed");
                }
                const auto action=s.history[i].action;
                path.push_back(action.to);
                previous.act(action);
            }
            if (now_ms()<end) response["root"]=pack(s,*policy);
            else response["status"]="timeout";
            return response;
        }
        if (defense) {
            Json response={{"gap_scope","pre_jam_parent"},{"parent_pot_chips",p.pot()},
                {"search_lanes",lanes},{"batch_size",settings.batch},
                {"cache_tables",preflop.size()+postflop.size()},
                {"hits",hits},{"approximate",approx},{"range_ms",t-start}};
            if (approx) {
                response["status"]="approximate_history";
                return response;
            }
            const PolicyTable empty;
            const auto& after_check=work.size()>prefix+1?*work[prefix+1].table:empty;
            auto result=solve_jam_defense(p,ranges,*work[prefix].table,after_check,int(end-t),
                                          1600,.3,data.value("wide",false));
            const auto& parent=result.parent;
            response.update({{"status",result.status},{"solve_ms",now_ms()-t},
                {"iterations",parent.iterations},{"gap_pct",parent.error_pct},
                {"br_chips",parent.br_ev},{"compatible_mass",parent.compatible_mass}});
            if (result.status=="ok" || result.status=="risk_rejected") {
                response["defense_before"]=risk_metrics(result.baseline);
                response["defense_after"]=risk_metrics(result.candidate);
                response["worst_br_increase_chips"]=result.worst_br_increase_chips;
                if (result.status=="ok") {
                    response["defense_mix"]=result.mix;
                    response["full_br_chips"]=result.raw_br_chips;
                    response["bound_vs_base_chips"]=result.bound_chips;
                    response["full_bound_vs_base_chips"]=result.raw_bound_chips;
                    response["bound_vs_full_chips"]=result.from_full_bound_chips;
                }
            }
            if (result.status=="ok" && now_ms()<end) response["root"]=pack(s,result.table);
            else if (result.status=="ok") response["status"]="timeout";
            return response;
        }
        auto result=solve(s,ranges,int(end-t),s.street==3 ? 1600 : 500,.3,data.value("wide",false));
        Json response={{"status",result.status},{"hits",hits},{"approximate",approx},
            {"range_ms",t-start},{"solve_ms",now_ms()-t},{"iterations",result.iterations},
            {"gap_pct",result.error_pct},{"br_chips",result.br_ev},{"compatible_mass",result.compatible_mass}};
        if (result.status=="ok" && result.error_pct>=0 && result.error_pct<=.3)
            response["root"]=pack(s,result.table);
        return response;
    }
};
} // namespace

int coordinator(const Config& cfg) {
    std::unique_ptr<Controller> player;
    std::string active;
    uint64_t hand_id=0;
    for (;;) {
        Json q;
        try { q=receive(STDIN_FILENO,0); } catch (...) { return 0; }
        Json response={{"sequence",q.at("sequence")}};
        try {
            std::string mode=q.at("mode");
            if (!player || mode!=active) {
                auto opt=cfg;
                opt.mode=active=mode;
                opt.limit_ms=q.at("limit_ms");
                opt.wide=q.at("wide");
                player=std::make_unique<Controller>(opt);
                if (q.value("warmup",false)) player->warmup();
            }
            if (q.value("warmup",false)) response["result"]=true;
            else {
                auto id=q.at("id").get<uint64_t>();
                if (id!=hand_id) { player->new_hand(); hand_id=id; }
                Rng random(q.at("action_seed").get<uint64_t>());
                auto d=player->choose(decode(q),q.at("hand").get<Hand>(),random);
                response["result"]=d.json();
            }
        } catch (const std::exception& e) { response["error"]=std::string(e.what()).substr(0,500); }
        try { send_frame(STDOUT_FILENO,response,0); } catch (...) { return 0; }
    }
}

struct TablePlayer::Impl {
    Process proc;
    uint64_t hand_id=0;
    bool degraded=false;
    explicit Impl(const Config& cfg):proc(cfg,false) {
        signal(SIGPIPE,SIG_IGN);
        proc.group=true;
        if (cfg.limit_ms<50 || cfg.limit_ms>2850 || cfg.threads<1 || cfg.threads>8)
            throw std::invalid_argument("limit 50..2850 ms, threads 1..8");
        if (!valid_mode(cfg.mode))
            throw std::invalid_argument("unknown mode");
        auto q=options();
        q["warmup"]=true;
        proc.request(q,now_ms()+8500);
    }
    Json options() const {
        return {{"mode",degraded?"base":proc.cfg.mode},{"wide",proc.cfg.wide},
                {"limit_ms",proc.cfg.limit_ms}};
    }
};
TablePlayer::TablePlayer(const Config& cfg):impl(std::make_unique<Impl>(cfg)) {}
TablePlayer::~TablePlayer()=default;
void TablePlayer::new_hand(std::string mode) {
    if (!valid_mode(mode))
        throw std::invalid_argument("unknown mode");
    impl->proc.cfg.mode=std::move(mode);
    impl->degraded=false;
    ++impl->hand_id;
}
Decision TablePlayer::choose(const State& s,Hand h,Rng& rng) {
    double start=now_ms();
    s.validate();
    Action backup{s.call()?Kind::Fold:Kind::Check};
    if (!s.legal(backup) || h[0]<0 || h[1]<0 || h[0]>=52 || h[1]>=52 ||
        h[0]==h[1] || blocked(h,s.board)) throw std::invalid_argument("invalid table input");
    auto packet=encode(s);
    packet.update(impl->options());
    packet["id"]=impl->hand_id;
    packet["hand"]=h;
    packet["action_seed"]=rng();
    auto& proc=impl->proc;
    try {
        auto reply=proc.request(packet,start+proc.cfg.limit_ms);
        auto d=distribution(reply.at("policy"),s);
        auto a=parse_action(reply.at("action").get<std::string>());
        if (!(prob(d,a)>0) || reply.at("event")!=s.history.size() || now_ms()-start>proc.cfg.limit_ms)
            throw std::runtime_error("invalid or late table reply");
        reply.erase("action");
        reply.erase("policy");
        reply["ms"]=now_ms()-start;
        return {a,d,reply};
    } catch (const std::exception&) {
        proc.stop();
        impl->degraded=true;
        return {backup,{{backup,1}},{{"source","emergency"},{"status","controller_failed"},
                                  {"ms",now_ms()-start}}};
    }
}

int worker(const Config& cfg,bool searching) {
    std::unique_ptr<River> net;
    std::unique_ptr<Search> search;
    for (;;) {
        Json j;
        try { j=receive(STDIN_FILENO,0); } catch (...) { return 0; }
        Json response={{"sequence",j.at("sequence")}};
        try {
            if (!net) net=std::make_unique<River>(cfg.model,searching?std::min(2,cfg.threads):cfg.threads);
            if (searching && !search) search=std::make_unique<Search>(*net,cfg);
            // The Slumbot adapter is the only 200 BB entry point. Public
            // HU100 encoders and arena fixtures retain their original schema.
            auto s=State::start();
            if (j.value("worker_initial",10000)==20000) {
                s=State::start(j.at("button").get<int>(),20000);
                auto board=parse_cards(j.at("board").get<std::string>());
                for (const auto& t:j.at("actions")) advance(s,parse_action(t.get<std::string>()),board);
                s.reveal(board);
                s.validate();
            } else s=decode(j);
            if (j.value("warmup",false)) {
                net->predict(s,{0,1});
                response["result"]=true;
            } else if (searching) {
                response["result"]=search->search(s,j);
            } else {
                response["result"]=encode(net->predict(s,j.at("hand").get<Hand>()));
            }
        } catch (const std::exception& e) { response["error"]=std::string(e.what()).substr(0,500); }
        try { send_frame(STDOUT_FILENO,response,0); } catch (...) { return 0; }
    }
}

struct Controller::Impl {
    Config cfg;
    Process base,search;
    struct Commit { State state; Hand hand; Decision decision; Json table; };
    std::map<size_t,Commit> decisions;
    memory::Guard guard;
    explicit Impl(const Config& c):cfg(c),base(c,false),search(c,true) {
        if (!valid_mode(cfg.mode))
            throw std::invalid_argument("expected base, shadow, river, hybrid, defense, plan, robust or multi");
        if (cfg.limit_ms<50 || cfg.limit_ms>2850 || cfg.threads<1 || cfg.threads>8)
            throw std::invalid_argument("limit 50..2850 ms, threads 1..8");
        signal(SIGPIPE,SIG_IGN);
    }
    long memory() const {
        long n=footprint(getpid());
        if (n<0) return -1;
        for (auto p:{&base,&search}) if (p->pid>0) {
            const long value=footprint(p->pid);
            if (value<0) return -1;
            n+=value;
        }
        return n;
    }
    Decision choose(const State& s,Hand h,Rng& rng) {
        const auto started=now_ms();
        s.validate();
        const bool multi=cfg.mode=="multi";
        const bool robust=cfg.mode=="robust" || multi;
        if (s.terminal || (s.initial!=10000 && !(robust && s.initial==20000)) || h[0]<0 || h[1]<0 || h[0]>=52 || h[1]>=52 ||
            h[0]==h[1] || blocked(h,s.board))
            throw std::invalid_argument("expected supported live decision with two unblocked cards");
        if (h[0]>h[1]) std::swap(h[0],h[1]);
        const auto index=s.history.size();
        if (auto it=decisions.find(index); it!=decisions.end()) {
            if (it->second.state!=s || it->second.hand!=h)
                throw std::invalid_argument("decision conflicts with committed event");
            return it->second.decision;
        }
        bool prior_emergency=false, abandoned=false;
        for (auto& [n,c]:decisions) {
            const auto& p=c.state;
            if (n>=index || p.actor!=s.actor || p.button!=s.button || p.initial!=s.initial || c.hand!=h ||
                p.board.size()>s.board.size() || !std::equal(p.board.begin(),p.board.end(),s.board.begin()) ||
                !std::equal(p.history.begin(),p.history.end(),s.history.begin()) ||
                c.decision.action!=s.history[n].action)
                throw std::invalid_argument("history diverges from committed action");
            prior_emergency |= c.decision.stats.at("source")=="emergency";
            abandoned |= p.street==3 && c.table.is_null();
        }
        auto call=encode(s);
        if (s.initial==20000) call["worker_initial"]=20000;
        Dist fallback={{{s.call()?Kind::Fold:Kind::Check},1}};
        Decision d{{},fallback,{{"source","emergency"},{"status","not_requested"}}};
        auto& info=d.stats;
        const auto hard=started+cfg.limit_ms;
        const auto reserve=std::min(180.,cfg.limit_ms*.12);
        const bool defense=cfg.mode=="defense";
        const bool plan=cfg.mode=="plan" || robust;
        const bool scheduled=defense ? facing_river_jam(s) :
            cfg.mode!="base" && (s.street==3 || (s.street==2 && cfg.mode!="river" && !plan));
        info["scheduled"]=scheduled;
        Json root;
        try {
            auto input=call;
            input["hand"]=h;
            d.policy=distribution(base.request(input,std::min(started+600,hard-reserve)),s);
            info["source"]="river_v3";
        } catch (const std::exception& e) {
            info["status"]="base_failed";
            info["error"]=e.what();
        }
        info["base_ms"]=now_ms()-started;
        const auto level=pressure();
        const char* blocked_by=guard.check(level,memory(),now_ms());
        if (blocked_by) search.stop();
        if (scheduled) {
            info["memory_level"]=memory::name(level);
            if (blocked_by) info["memory_reason"]=blocked_by;
        }
        if (scheduled && info["source"]!="emergency") {
            if (prior_emergency) info["status"]="unreliable_history";
            else if (plan && abandoned) info["status"]="plan_abandoned";
            else if (s.history.size()>32) info["status"]="history_truncated";
            else if (blocked_by) info["status"]="memory_pressure";
            else if (hard-now_ms()<reserve+100) info["status"]="no_budget";
            else try {
                call["committed"]=Json::object();
                for (auto& [n,c]:decisions) if (!c.table.is_null())
                    call["committed"][std::to_string(n)]=c.table;
                call["deadline"]=hard-std::min(500.,cfg.limit_ms*.23);
                call["wide"]=cfg.wide;
                if (defense) call["defense"]=true;
                if (plan) call["plan"]=true;
                if (robust) call["robust"]=true;
                if (multi) call["multi"]=true;
                long peak=0;
                const auto watch=[&] {
                    auto current=memory();
                    peak=std::max(peak,current);
                    const auto observed=pressure();
                    if (const char* reason=guard.check(observed,current,now_ms())) {
                        info["memory_reason"]=reason;
                        info["memory_level"]=memory::name(observed);
                        info["search_peak_mib"]=peak;
                        throw std::runtime_error("search memory guard");
                    }
                };
                auto result=search.request(call,hard-reserve,watch);
                info["search_peak_mib"]=peak;
                if (result.at("status")=="memory_pressure") {
                    search.stop();
                    guard.check(memory::Level::critical,0,now_ms());
                }
                if (result.contains("root")) {
                    const double gap=result.at("gap_pct").get<double>();
                    if (!std::isfinite(gap) || gap<0 || gap>.3 || result.at("status")!="ok")
                        throw std::runtime_error("unverified solver output");
                    if (defense) {
                        const auto& before=result.at("defense_before");
                        const auto& after=result.at("defense_after");
                        auto payoff=[](const Json& risk,const char* key) {
                            const double x=risk.at(key).get<double>();
                            if (!std::isfinite(x) || std::abs(x)>10000.000001)
                                throw std::runtime_error("invalid defense risk");
                            return x;
                        };
                        const double mix=payoff(result,"defense_mix");
                        const double full=payoff(result,"full_br_chips");
                        const double bound=payoff(result,"bound_vs_base_chips");
                        const double old_bound=payoff(result,"full_bound_vs_base_chips");
                        if (mix<=0 || mix>1 || bound<0 || bound>old_bound ||
                            payoff(after,"br_chips")>full || full>=payoff(before,"br_chips")-1e-5 ||
                            result.at("gap_scope")!="pre_jam_parent" ||
                            payoff(after,"br_chips")>=payoff(before,"br_chips")-1e-5 ||
                            payoff(after,"jam_chips")>payoff(before,"jam_chips"))
                            throw std::runtime_error("failed defense risk check");
                    }
                    if (plan) {
                        if (robust) {
                            const bool direct=facing_river_jam(s) && s.history.size()>1 &&
                                s.history[s.history.size()-2].street!=3;
                            const double mix=result.at("guard_mix"), bound=result.at("guard_bound_pct");
                            const double stress=result.at("guard_stress_pct");
                            if (result.at("opening_guard")!=direct ||
                                !(mix>=0 && mix<=1 && bound>=0 && bound<=.01 &&
                                  stress>=0 && stress<=.1 && bound<=gap) ||
                                (!direct && (mix || bound || stress)))
                                throw std::runtime_error("invalid opening guard");
                        }
                        const int locks=result.at("locked");
                        if (locks<0 || locks>2 ||
                            result.at("gap_scope")!=(locks?"locked_river_root":"river_root") ||
                            (locks && !result.at("extended").get<bool>()))
                            throw std::runtime_error("unverified river plan scope");
                    }
                    auto table=unpack(s,result.at("root"));
                    if (multi) {
                        const auto delta=result.at("multi_delta_pct").get<std::array<double,3>>();
                        const int off=result.at("multi_off");
                        if (off<0 || off>1 || (off==1)!=result.at("approximate").get<bool>() ||
                            result.at("multi_used")!=MultiRange::accept(delta) ||
                            !std::all_of(delta.begin(),delta.end(),[](double x){return std::isfinite(x);}))
                            throw std::runtime_error("invalid multi-range decision");
                    }
                    const bool approve=cfg.mode!="shadow" && (multi || !result.at("approximate").get<bool>()) &&
                        result.at("status")=="ok" && result.at("gap_pct").get<double>()<=.3 &&
                        now_ms()<hard-25;
                    info["candidate"]=encode(table[combo(h)]);
                    if (approve) {
                        info["source"]="experimental_dcfr";
                        info["baseline"]=encode(d.policy);
                        d.policy=table[combo(h)];
                        root=std::move(result.at("root"));
                    }
                    result.erase("root");
                }
                info.update(result);
            } catch (const std::exception& e) {
                info["status"]=info.contains("memory_reason")?"memory_pressure":"search_failed";
                info["error"]=e.what();
            }
        }
        const long size=memory();
        // Existing clients treat zero as missing.
        info["footprint_mib"]=std::max(0L,size);
        if (size<0) info["footprint_unavailable"]=true;
        if (!root.is_null() && now_ms()>hard-10) {
            d.policy=distribution(info.at("baseline"),s);
            info["source"]="river_v3";
            info["status"]="stale";
            root=nullptr;
        }
        if (multi && info["source"]=="experimental_dcfr" && info.at("approximate")==true)
            info["status"]="ok_multi_approx";
        check_policy(s,d.policy);
        d.action=sample(d.policy,rng);
        info["event"]=index;
        info["ms"]=now_ms()-started;
        decisions.emplace(index,Commit{s,h,d,std::move(root)});
        return d;
    }
};

Controller::Controller(const Config& c):impl(std::make_unique<Impl>(c)) {}
Controller::~Controller()=default;
void Controller::new_hand() { impl->decisions.clear(); }
Decision Controller::choose(const State& s,Hand h,Rng& rng) { return impl->choose(s,h,rng); }
long Controller::footprint_mb() const { return impl->memory(); }
void Controller::warmup() {
    // A cold search starts within its first decision's monitored deadline.
    // Base-only hands need no resident search worker or second startup wait.
    const Json msg={{"warmup",true}};
    impl->base.request(msg,now_ms()+5000);
}
} // namespace hu
