// Distil a FROZEN search agent as a cheap training opponent. This executable
// uses only independent synthetic deals. It has no match, ledger or log reader.
#include "wpk9_v2/simulation.hpp"
#include "wpk9_v2/resolve.hpp"
#include <atomic>
#include <charconv>
#include <filesystem>
#include <iostream>
#include <thread>
#include <nlohmann/json.hpp>

namespace fs=std::filesystem;
namespace {
using namespace wpk2;
using namespace wpk2::sim;
using Json=nlohmann::ordered_json;
struct Example {
    Vector x;
    Probs target,legal,proposed,scores;
    std::array<float,4> info;
};
static_assert(sizeof(Example)==140*sizeof(float));

// Cross-check the exported student's holdout score with the exact CPU
// inference and action-selection code used by the synthetic opponents.
void audit(const char* file,const char* rows){
    Model student(file);
    const auto& t=student.tuning;
    if(student.calibrated||t.prior||t.risk||t.pressure||t.temperature<=0)
        throw std::runtime_error("expected distilled policy");
    Start start{{},Seats(511),8,3,6,3};
    start.stack.fill(600);
    Betting initial(start);
    Menu m(initial,Path{},0);
    std::ifstream input(rows,std::ios::binary);
    if(!input)throw std::runtime_error("missing teacher rows");
    int count=0,matches=0,search=0;
    double tv=0,search_tv=0;
    Example x;
    while(input.read(reinterpret_cast<char*>(&x),sizeof(x))){
        for(int j=0;j<=fold;++j)m.ok[j]=bool(x.legal[j]);
        const auto p=distribution(m,utility(student.eval(x.x),m,t),t.temperature);
        double gap=0;
        for(int j=0;j<=fold;++j)gap+=std::abs(p[j]-x.target[j])*.5;
        ++count;tv+=gap;
        matches+=look::argmax(m,p)==look::argmax(m,x.target);
        if(x.info[2]){++search;search_tv+=gap;}
    }
    if(!input.eof()||input.gcount()||!count||!search)throw std::runtime_error("bad holdout rows");
    std::cout<<Json{{"rows",count},{"matches",matches},{"searched",search},{"tv",tv/count},
        {"search_tv",search_tv/search}}.dump()<<'\n';
}

int num(const char* str,int lo,int hi){
    int x;
    auto end=str+std::char_traits<char>::length(str);
    auto [last,error]=std::from_chars(str,end,x);
    if(error!=std::errc{}||last!=end||x<lo||x>hi)throw std::invalid_argument("invalid number");
    return x;
}
struct Teacher {
    fs::path dir;
    int seed,hands,parts,room;
    look::Bundle model;
    std::vector<Model> population;
    std::atomic_int next{0};
    std::vector<Json> info;
    Teacher(const char* dest,int dataSeed,int per,int count,int panel,const char* file)
        :dir(dest),seed(dataSeed),hands(per),parts(count),room(panel),model(file),info(count){}
    void part(int index) {
        Stream stream{mix((uint64_t(seed)<<32)|unsigned(index))};
        const auto final=dir/("part-"+std::to_string(index)+".bin");
        const auto path=final.string()+".partial";
        std::ofstream out(path,std::ios::binary);
        out.exceptions(std::ios::badbit|std::ios::failbit);
        int rows=0,adopted=0,changed=0,limited=0;
        std::array<int,4> byStreet{};
        for(int i=0;i<hands;++i) {
            // Only the seat holding the immutable teacher makes expensive
            // queries. Other seats sample from internal policies on their own
            // observations. Short and mixed stacks are independent of cards.
            const int hero=stream.index(9),button=stream.index(9);
            Start initial{{},Seats(511),button,3,6,room<3?3:6};
            int depth=std::array{120,300,600,600,600,600,900,1200,1800}[stream.index(9)];
            const bool equal=stream.unit()<.42;
            const double share=.05+.88*stream.unit();
            Roster group;
            for(int a=0;a<9;++a){
                auto seat=random_player(stream,population,share);
                if(seat.style==3){
                    seat.model=&population[stream.index(int(population.size()))];
                    seat.temp=seat.model->tuning.temperature*(.73f+stream.unit()*.9f);
                }
                group[a]=seat;
                initial.stack[a]=equal?depth:stream.unit()<.17?18+stream.index(183):
                    int((.25+2.3*stream.unit())*depth);
            }
            Deal cards(stream.next());
            Trace tr;
            Betting s(initial);
            look::History frames;
            while(!s.done()&&s.live[hero]&&s.stack[hero]){
                int a=s.actor;
                Action action{};
                if(a==hero) {
                    const auto h=cards.hole[a];
                    const auto& b=cards.board[s.street];
                    Advice advice(model.value,s,tr.path,h,b,room);
                    const auto old=advice.prob;
                    auto study=look::polish(model,s,tr.path,frames,h,b,room,5408,
                        {look::Clock::time_point::max()},advice);
                    const auto& m=advice.menu;
                    const double draw=cards.draw(s,tr);
                    action=m.move[choose(advice.prob,draw)];
                    // Exclude incomplete searches from supervision. An ordinary
                    // skipped decision remains a valid, useful expert example.
                    if(study.limited)++limited;
                    else{
                        Example e{features(s,tr.path,advice.view,m,room),advice.prob,{},old,advice.scores,
                            {float(s.street),float(room),float(study.accepted),float(study.enumerated)}};
                        for(int k=0;k<=fold;++k)e.legal[k]=float(m.ok[k]);
                        out.write(reinterpret_cast<const char*>(&e),sizeof(e));
                        ++rows;
                        ++byStreet[s.street];
                        adopted+=study.accepted;
                        changed+=choose(old,draw)!=choose(advice.prob,draw);
                    }
                }else{
                    action=decide(cards,s,tr,group,room);
                    // Rare off-policy choices alter future states only.
                    if(stream.unit()<.028){
                        Menu m(s,tr.path,room);
                        int k=stream.index(5);
                        if(m.ok[k])action=m.move[k];
                    }
                }
                frames.push_back({s,tr.path,action});
                tr.act(s,action);
            }
        }
        out.close();
        fs::rename(path,final);
        info[index]={{"rows",rows},{"street",byStreet},{"adopted",adopted},{"changed",changed},{"limited",limited}};
        std::cerr<<"finished shard "<<index<<" rows "<<rows<<" refined "<<adopted<<'\n';
    }
};
}
int main(int argc,char** argv)try{
    if(argc==4&&std::string_view(argv[1])=="--audit"){
        audit(argv[2],argv[3]);return 0;
    }
    if(argc<9)throw std::invalid_argument("usage: wpk2_teacher DIR seed hands parts jobs room BUNDLE opponent ...");
    Teacher t(argv[1],num(argv[2],1,2147483647),num(argv[3],1,1000000),
        num(argv[4],1,1000),num(argv[6],0,5),argv[7]);
    int jobs=num(argv[5],1,12);
    for(int i=8;i<argc;++i)t.population.emplace_back(argv[i]);
    if(!fs::create_directories(t.dir))throw std::runtime_error("use a new data directory");
    std::atomic_bool failed=false;
    std::vector<std::thread> workers;
    for(int j=0;j<jobs;++j)workers.emplace_back([&]{
        try{
            while(!failed){
                int i=t.next++;
                if(i>=t.parts)break;
                t.part(i);
            }
        }catch(const std::exception& e){std::cerr<<e.what()<<'\n';failed=true;}
    });
    for(auto& worker:workers)worker.join();
    if(failed)return 1;
    Json result={{"format","wpk2-teacher-1"},{"room",t.room},{"seed",t.seed},
        {"deals",int64_t(t.hands)*t.parts},{"teacher",std::to_string(t.model.digest)},{"shards",t.info}};
    std::cout<<result.dump()<<'\n';
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}

