#include "hu/cfr.hpp"
#include <cerrno>
#include <csignal>
#include <filesystem>
#include <fcntl.h>
#include <poll.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

namespace hu {
MenuProjection project_cfr_menu(const State& s,const Dist& original) {
    check_policy(s,original);
    const auto menu=cfr_menu(s);
    MenuProjection result;
    for (auto a:menu) result.policy.push_back({a,0.});
    for (const auto& [a,p]:original) {
        auto& dst=result.policy;
        auto exact=std::find_if(dst.begin(),dst.end(),[&](auto& c){return c.action==a;});
        if (exact!=dst.end()) {
            exact->prob+=p;
            continue;
        }
        if (a.kind!=Kind::Raise || dst.empty() || dst.back().action.kind!=Kind::Raise)
            throw std::logic_error("cannot project action on CFR menu");
        result.moved+=p;
        if (a.to>dst.back().action.to) {
            // Deep overbets and open shoves have no in-menu upper bracket.
            dst.back().prob+=p;
            result.clipped+=p;
            continue;
        }
        // Preserve both raise mass and mean raise-to between adjacent targets.
        auto hi=std::find_if(dst.begin(),dst.end(),[&](auto& c){return c.action.to>a.to;});
        if (hi==dst.end() || hi==dst.begin() || (hi-1)->action.kind!=Kind::Raise)
            throw std::logic_error("raise below CFR minimum");
        auto lo=hi-1;
        const double t=double(a.to-lo->action.to)/(hi->action.to-lo->action.to);
        lo->prob+=p*(1-t);
        hi->prob+=p*t;
    }
    check_policy(s,result.policy);
    return result;
}

CfrBridge::CfrBridge(const Config& config,std::string python,bool fixture_only):fixture(fixture_only) {
    std::string path=std::filesystem::path(config.executable).parent_path().parent_path()/"tools/cfr_bridge.py";
    int pair[2];
    signal(SIGPIPE,SIG_IGN);
    if (socketpair(AF_UNIX,SOCK_STREAM,0,pair)<0) throw std::runtime_error("cannot open CFR channel");
    fcntl(pair[0],F_SETFD,FD_CLOEXEC);
    posix_spawn_file_actions_t io;
    posix_spawn_file_actions_init(&io);
    posix_spawn_file_actions_adddup2(&io,pair[1],STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&io,pair[1],STDOUT_FILENO);
    posix_spawn_file_actions_addclose(&io,pair[0]);
    posix_spawn_file_actions_addclose(&io,pair[1]);
    char* args[]={python.data(),const_cast<char*>("-u"),path.data(),
                  fixture?const_cast<char*>("--test-menu"):nullptr,nullptr};
    pid_t child;
    int err=posix_spawnp(&child,python.c_str(),&io,nullptr,args,environ);
    posix_spawn_file_actions_destroy(&io);
    close(pair[1]);
    if (err) { close(pair[0]); throw std::runtime_error("cannot start CFR interpreter, set --cfr-python"); }
    pid=child;
    fd=pair[0];
}

CfrBridge::~CfrBridge() {
    if (fd>=0) close(fd);
    if (pid>0) {
        kill(pid,SIGTERM);
        for (int i=0;i<20;++i) {
            if (waitpid(pid,nullptr,WNOHANG)==pid) return;
            usleep(10000);
        }
        kill(pid,SIGKILL);
        waitpid(pid,nullptr,0);
    }
}

Json CfrBridge::exchange(const Json& q) {
    auto line=q.dump()+"\n";
    const double end=now_ms()+(first?1800000:10000);
    first=false;
    for (size_t i=0;i<line.size();) {
        auto n=write(fd,line.data()+i,line.size()-i);
        if (n<0 && errno==EINTR) continue;
        if (n<=0) throw std::runtime_error("CFR connection lost");
        i+=n;
    }
    std::string response;
    while (response.empty() || response.back()!='\n') {
        pollfd channel{fd,POLLIN,0};
        auto left=end-now_ms();
        if (left<=0) throw std::runtime_error("CFR timeout");
        auto ready=poll(&channel,1,int(std::ceil(left)));
        if (ready<0 && errno==EINTR) continue;
        if (ready<=0) throw std::runtime_error("CFR no reply");
        char block[2048];
        auto n=read(fd,block,sizeof(block));
        if (n<=0 || response.size()+n>16384) throw std::runtime_error("invalid CFR frame");
        response.append(block,n);
    }
    auto r=Json::parse(response);
    if (r.contains("error")) throw std::runtime_error("CFR: "+r.at("error").get<std::string>());
    return r;
}

void CfrBridge::warmup() {
    identity=exchange({{"op","identity"}});
    const auto& digest=identity.at("weights_sha256");
    if (identity.at("release")!="v0.5.3" || identity.at("fixture_only")!=fixture ||
        (fixture ? !digest.is_null() :
            digest!="c3a8edc4cc78098f07ac3e4ecbbb3dacae298a266b9fcd5fc788d0e2b6fcfc8e"))
        throw std::runtime_error("CFR release or weight digest mismatch");
    query(State::start(),{0,1});
    counts=Json::object();
}

Dist CfrBridge::query(const State& s,Hand h) {
    auto q=encode(s);
    q["hand"]=cards(h);
    auto r=exchange(q);
    std::string mode=r.at("mode");
    if (fixture!=r.value("fixture_only",false) || (fixture?mode!="synthetic_menu":
        mode!="exact" && mode!="translated" && mode!="uniform"))
        throw std::runtime_error("unexpected CFR policy source");
    const bool fallback=r.at("fallback").get<bool>();
    if (fallback!=(fixture || mode=="uniform"))
        throw std::runtime_error("inconsistent CFR fallback flag");
    auto dist=distribution(r.at("policy"),s);
    last={{"event",s.history.size()},{"street",s.street},{"mode",mode},
          {"reason",r.at("reason")},{"bound_reached",r.at("bound_reached")},
          {"translation_states",r.at("translation_states")}};
    if (fallback)
        counts["fallback"]=counts.value("fallback",0)+1;
    counts[mode]=counts.value(mode,0)+1;
    return dist;
}
}
