#pragma once
// Synthetic sessions and the optional single-opponent research lane share
// these sufficient statistics. No cards, identities, profit or showdown data.
#include "wpk9_v2/bundle.hpp"

namespace wpk2::history {
constexpr int fields=12;
using Style=std::array<float,2*fields>;
struct Counter {
    std::array<double,2*fields> xy{};
    void add(int j,double y){
        xy[2*j]+=1;
        xy[2*j+1]+=y;
    }
    void commit(const Counter& action){
        for(size_t k=0;k<xy.size();++k)xy[k]=xy[k]*.976+action.xy[k];
    }
    void record(bool post,bool first,bool unopened,bool facing,bool free,bool raises,
                bool paid,bool folded,double fraction) {
        if(!post) {
            if(first){add(0,paid); add(1,raises);}
            if(unopened)add(2,raises);
            if(facing&&!free){add(3,folded);add(4,raises);}
            if(raises)add(5,fraction>=.97);
        }else{
            if(free)add(6,raises);
            else {add(7,folded);add(8,raises);}
            if(raises){
                add(9,fraction>=.97);
                add(10,fraction<=.40);
                add(11,std::min(1.,fraction/2));
            }
        }
    }
    Style features()const {
        Style out{};
        constexpr double expectation[]={.35,.21,.23,.51,.16,.25,.40,.45,.12,.27,.22,.39};
        constexpr double prior[]={13,13,9,10,10,6,8,9,9,5,5,6};
        for(int i=0;i<fields;++i){
            const double n=xy[2*i],v=xy[2*i+1];
            if(!(n>=0&&n<=100000&&v>=0&&v<=n+1e-6))throw std::runtime_error("invalid public counts");
            out[2*i]=float((v-n*expectation[i])*3/(n+prior[i]));
            out[2*i+1]=float(n/(n+prior[i]));
        }
        return out;
    }
};

// A lightweight linear conditioning layer frozen after the synthetic run.
// Its first 96 columns add a constant to the first affine layer of the
// likelihood model for every possible hand. The last adjusts the family prior.
struct Conditioning {
    std::array<std::array<float,97>,2*fields> mat{};
    uint64_t actor=0;
    explicit Conditioning(const std::string& file){
        std::ifstream f(file,std::ios::binary);
        std::array<uint32_t,4> header{};
        uint64_t checksum;
        if(!f.read(reinterpret_cast<char*>(header.data()),16)||
            header!=std::array<uint32_t,4>{0x31485057,1,2*fields,97}||
            !f.read(reinterpret_cast<char*>(&actor),8)||
            !f.read(reinterpret_cast<char*>(&mat),sizeof(mat))||
            !f.read(reinterpret_cast<char*>(&checksum),8)||f.peek()!=EOF||
            checksum!=Model::checksum(reinterpret_cast<const unsigned char*>(&mat),sizeof(mat)))
            throw std::runtime_error("bad history layer");
        for(const auto& row:mat)for(float z:row)
            if(!std::isfinite(z)||std::abs(z)>24)throw std::runtime_error("invalid history coefficient");
    }
    void condition(look::Bundle& pack,const Style& x,float amount)const{
        if(pack.likelihood.digest!=actor||!(amount>=0&&amount<=1))
            throw std::runtime_error("incompatible likelihood model");
        std::array<float,97> z{};
        for(size_t i=0;i<x.size();++i)for(size_t j=0;j<z.size();++j)z[j]+=x[i]*mat[i][j];
        auto& a=pack.likelihood.nets.at(0).a.bias;
        for(int j=0;j<96;++j)a[j]+=amount*z[j];
        // Avoid ever treating either family as certain.
        float q=clip(pack.opt.field,.025f,.975f);
        if(amount&&z[96]!=0){
            float logit=std::log(q/(1.f-q))+amount*z[96];
            pack.opt.field=clip(1.f/(1.f+std::exp(-logit)),.025f,.975f);
        }
    }
};
} // namespace wpk2::history

