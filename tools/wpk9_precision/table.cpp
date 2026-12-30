// Generate the complete preflop table by exhaustive unordered runouts.
// One process per output directory. Completed chunks can be reused.
#include "wpk9_precision/equity.hpp"
#include <chrono>
#include <filesystem>
#include <iostream>
#include <set>

namespace fs=std::filesystem;
namespace {
using namespace wpk2::equity;
using Clock=std::chrono::steady_clock;
constexpr int chunk=64;

std::vector<uint32_t> catalogue() {
    std::set<uint32_t> keys;
    int pairs=0;
    for(int i=0;i<51;++i)for(int j=i+1;j<52;++j)
    for(int k=i+1;k<51;++k)if(k!=j)for(int l=k+1;l<52;++l)if(l!=j){
        ++pairs;
        keys.insert(canonical({i,j},{k,l}).number);
    }
    std::cerr<<"unordered pairs "<<pairs<<", classes "<<keys.size()<<'\n';
    require(pairs==812175&&keys.size()==classes,"incomplete canonical catalogue");
    return {keys.begin(),keys.end()};
}

Entry solve(uint32_t key) {
    auto [a,b]=decode(key);
    require(canonical(a,b).number==key,"bad canonical hand");
    std::array<int,48> cards{};
    int n=0;
    for(int i=0;i<52;++i)
        if(i!=a[0]&&i!=a[1]&&i!=b[0]&&i!=b[1])cards.at(n++)=i;
    require(n==48,"overlapping cards");
    hu::Board board(5);
    Count c{};
    uint32_t total=0;
    for(int i=0;i<n-4;++i){
        board[0]=cards[i];
        for(int j=i+1;j<n-3;++j){
            board[1]=cards[j];
            for(int k=j+1;k<n-2;++k){
                board[2]=cards[k];
                for(int l=k+1;l<n-1;++l){
                    board[3]=cards[l];
                    for(int m=l+1;m<n;++m){
                        board[4]=cards[m];
                        auto x=hu::rank7(a,board),y=hu::rank7(b,board);
                        c.win+=x>y;c.tie+=x==y;++total;
                    }
                }
            }
        }
    }
    require(total==boards&&(ordered(a,b)!=ordered(b,a)||c.lost()==c.win),"board count or symmetry");
    return {key,c};
}
void save(const fs::path& path,const std::vector<Entry>& rows,bool table){
    auto tmp=path.string()+".partial";
    std::ofstream stream(tmp,std::ios::binary);
    stream.exceptions(std::ios::badbit|std::ios::failbit);
    if(table)stream.write(reinterpret_cast<const char*>(header.data()),sizeof(header));
    stream.write(reinterpret_cast<const char*>(rows.data()),sizeof(Entry)*rows.size());
    const uint64_t h=checksum(rows);
    stream.write(reinterpret_cast<const char*>(&h),sizeof(h));
    stream.close();
    require(!fs::exists(path),"would overwrite existing results");
    fs::rename(tmp,path);
}
std::vector<Entry> read(const fs::path& file,size_t n){
    std::vector<Entry> rows(n);
    std::ifstream f(file,std::ios::binary);
    uint64_t tail=0;
    require(bool(f.read(reinterpret_cast<char*>(rows.data()),n*sizeof(Entry)))&&
        bool(f.read(reinterpret_cast<char*>(&tail),sizeof(tail)))&&f.peek()==EOF&&
        tail==checksum(rows),"changed chunk");
    return rows;
}
}
int main(int argc,char** argv)try{
    const auto t0=Clock::now();
    auto keys=catalogue();
    if(argc==2&&std::string(argv[1])=="--check"){
        for(auto i:{0,11,1709,7463,27728,47007}){
            auto e=solve(keys.at(i));
            std::cout<<i<<' '<<e.key<<' '<<e.count.win<<' '<<e.count.tie<<'\n';
        }
        std::cout<<"six cases "<<std::chrono::duration<double>(Clock::now()-t0).count()<<" s\n";
        return 0;
    }
    require(argc==2,"usage: wpk2_make_equity WORK_DIR or --check");
    fs::path dir=argv[1],dest=dir/"preflop.wpo";
    fs::create_directories(dir);
    require(!fs::exists(dest),"finished table already exists");
    std::vector<Entry> rows;
    for(size_t i=0;i<keys.size();i+=chunk){
        const auto n=std::min(size_t(chunk),keys.size()-i);
        fs::path path=dir/("part-"+std::to_string(i/chunk)+".bin");
        if(!fs::exists(path)){
            std::vector<Entry> batch;
            for(size_t j=0;j<n;++j)batch.push_back(solve(keys[i+j]));
            save(path,batch,false);
        }
        auto batch=read(path,n);
        for(size_t j=0;j<n;++j)require(batch[j].key==keys[i+j],"wrong chunk");
        rows.insert(rows.end(),batch.begin(),batch.end());
        std::cerr<<rows.size()<<'/'<<keys.size()<<" classes in "
                 <<std::chrono::duration<double>(Clock::now()-t0).count()<<" s\n";
    }
    save(dest,rows,true);
    Table t(dest.string());
    require(t.stamp==checksum(rows),"table did not reload");
    std::cout<<"PASS "<<rows.size()<<' '<<uint64_t(rows.size())*boards<<" conditional boards\n";
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
