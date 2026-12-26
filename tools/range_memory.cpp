// One macOS process per profile, driven by range_memory.py. No controller,
// action sampling, solver, cache or fallback path is linked into this worker.
#include "hu/decision.hpp"
#include "hu/range.hpp"
#include "hu/river.hpp"
#include "hu/search_memory.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <fstream>
#include <future>
#include <iostream>
#include <thread>
#ifdef __APPLE__
#include <libproc.h>
#include <sys/sysctl.h>
#include <unistd.h>
#endif

namespace {
using namespace hu;
constexpr int interval_ms=10;
constexpr int intra=2;

struct Profile { int sessions, lanes, batch; };
Profile profile(std::string_view name) {
    if (name=="legacy") return {3,3,64};
    if (name=="shared5") return {1,5,16};
    if (name=="shared6") return {1,6,16};
    throw std::invalid_argument("unknown range profile");
}

struct Usage { uint64_t bytes, lifetime_peak; int flags; };
Usage sample_usage() {
#ifdef __APPLE__
    int flags=0;
    size_t size=sizeof(flags);
    if (sysctlbyname("kern.memorystatus_vm_pressure_level",&flags,&size,nullptr,0) ||
        size!=sizeof(flags) || memory::level(flags)==memory::Level::unknown)
        throw std::runtime_error("unavailable macOS pressure reading");
    if (memory::level(flags)==memory::Level::critical)
        throw std::runtime_error("critical macOS memory pressure, aborting benchmark");
    rusage_info_v4 r{};
    if (proc_pid_rusage(getpid(),RUSAGE_INFO_V4,reinterpret_cast<rusage_info_t*>(&r)))
        throw std::runtime_error("cannot read physical footprint");
    return {r.ri_phys_footprint,r.ri_lifetime_max_phys_footprint,flags};
#else
    throw std::runtime_error("physical footprint benchmark requires macOS");
#endif
}

template<class F> Json measure(F run) {
    auto before=sample_usage();
    auto peak=before.bytes;
    int normal=0, warning=0;
    auto count=[&](Usage u) {
        peak=std::max(peak,u.bytes);
        if (memory::level(u.flags)==memory::Level::normal) ++normal;
        else ++warning;
    };
    count(before);
    std::atomic<bool> stop=false;
    auto watcher=std::async(std::launch::async,[&] {
        try {
            while (!stop.load()) {
                count(sample_usage());
                std::this_thread::sleep_for(std::chrono::milliseconds(interval_ms));
            }
        } catch (...) { stop=true; throw; }
    });
    const double begin=now_ms();
    try { run(stop); }
    catch (...) { stop=true; watcher.get(); throw; }
    const double elapsed=now_ms()-begin;
    stop=true;
    watcher.get();
    auto after=sample_usage();
    count(after);
    return {{"wall_ms",elapsed},{"before_bytes",before.bytes},{"after_bytes",after.bytes},
            {"sampled_peak_bytes",peak},{"lifetime_peak_bytes",after.lifetime_peak},
            {"pressure_before",before.flags},{"pressure_after",after.flags},
            {"pressure_samples",{{"normal",normal},{"warning",warning}}}};
}

// Include the table, combo and action identity in every binary record so the
// driver can reject missing, reordered or changed actions before comparing p.
struct Record { uint16_t combo; uint8_t table, kind; int32_t to; double p; };
static_assert(sizeof(Record)==16);
size_t dump(std::ofstream& out,const std::vector<State>& states,
            const std::vector<PolicyTable>& tables) {
    size_t n=0, valid=0;
    for (size_t i=0;i<states.size();++i) {
        if (tables[i].size()!=1326) throw std::runtime_error("incomplete range table");
        for (uint16_t h=0;h<1326;++h) {
            const auto& dist=tables[i][h];
            if (blocked(hand_of(h),states[i].board)) {
                if (!dist.empty()) throw std::runtime_error("blocked combo");
                continue;
            }
            check_policy(states[i],dist);
            ++valid;
            for (const auto& [a,p]:dist) {
                const Record row{h,uint8_t(i),uint8_t(a.kind),a.to,p};
                out.write(reinterpret_cast<const char*>(&row),sizeof(row));
                ++n;
            }
        }
    }
    if (valid!=10748 || !out) throw std::runtime_error("incomplete range export");
    return n;
}
} // namespace

int main(int argc,char** argv) try {
    if (argc!=5) throw std::invalid_argument("usage: range_memory PROFILE ROUNDS MODEL RECORDS");
    const auto cfg=profile(argv[1]);
    const int rounds=std::stoi(argv[2]);
    if (rounds<1 || rounds>12) throw std::invalid_argument("expected 1..12 rounds");
    const auto jam=decode({{"button",0},{"board","AhJh4sTh2c"},
        {"actions",{"r250","r1125","c","r1125","c","x","x","r3375","r7750"}}});
    std::vector<State> states;
    State parent=State::start(jam.button);
    for (size_t i=0;i+1<jam.history.size();++i) {
        states.push_back(parent);
        advance(parent,jam.history[i].action,jam.board);
    }
    if (states.size()!=8 || parent.call()<=0 || jam.call()<=0 || jam.stack[1-jam.actor])
        throw std::logic_error("expected a river jam over an open bet");
    states.push_back(jam);
    std::ofstream out(argv[4],std::ios::binary);
    if (!out) throw std::runtime_error("cannot create temporary policy file");
    Json result={{"profile",argv[1]},{"sessions",cfg.sessions},{"lanes",cfg.lanes},
                 {"intra",intra},{"batch",cfg.batch},{"public",encode(jam)},
                 {"tables",states.size()},{"sampling_interval_ms",interval_ms},
                 {"rounds",Json::array()}};
    std::vector<std::unique_ptr<River>> models;
    result["load"]=measure([&](const auto& stop) {
        for (int j=0;j<cfg.sessions && !stop.load();++j)
            models.push_back(std::make_unique<River>(argv[3],intra));
    });
    for (int trial=0;trial<rounds;++trial) {
        std::vector<PolicyTable> tables(states.size());
        auto stats=measure([&](const auto& stop) {
            // Match the longest-first queue in the public-prefix search.
            std::atomic<size_t> cursor=0;
            auto fill=[&](int lane) {
                auto& model=*models.at(cfg.sessions==1?0:lane);
                while (!stop.load()) {
                    auto pos=cursor++;
                    if (pos>=states.size()) return;
                    auto i=states.size()-1-pos;
                    tables[i]=model.predict_all(states[i],cfg.batch,[&]{return stop.load();});
                }
            };
            std::vector<std::future<void>> jobs;
            for (int j=1;j<cfg.lanes;++j)
                jobs.push_back(std::async(std::launch::async,fill,j));
            fill(0);
            for (auto& job:jobs) job.get();
            if (stop.load()) return;
            Ranges ranges;
            for (auto& range:ranges) range.fill(1.);
            for (size_t i=0;i+1<states.size();++i) {
                auto& s=states[i];
                if (condition(ranges[s.actor],s,tables[i],jam.history[i].action))
                    throw std::runtime_error("unexpected off-menu action");
            }
            for (auto& range:ranges) normalize(range,jam.board);
        });
        stats["actions"]=dump(out,states,tables);
        tables.clear();
        stats["released_bytes"]=sample_usage().bytes;
        result["rounds"].push_back(std::move(stats));
    }
    out.close();
    if (!out) throw std::runtime_error("range export failed");
    result["lifetime_peak_bytes"]=sample_usage().lifetime_peak;
    std::cout<<result.dump()<<'\n';
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
