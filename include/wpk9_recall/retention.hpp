#pragma once
// Learn how much of a seat's short, medium and long traces to trust
// separately before and after the flop. All inputs end at the prior deal.
#include "wpk9_fusion/memory.hpp"
#include <fstream>

namespace wpk2::recall {
using fusion::Memory;
using history::Counter;
using drift::Observation;
using Weights=std::array<Memory::Values,2>;
using Features=std::array<float,48>;
using drift::require;

inline Features features(const Memory& m){
    Features f{};
    const auto& t=m.traces;
    const auto a=t[0].total.features(),b=t[1].total.features(),c=t[2].total.features();
    for(int i=0;i<12;++i){
        f[i]=a[i*2];
        f[i+12]=b[i*2]-a[i*2];
        f[i+24]=c[i*2]-a[i*2];
    }
    auto w=m.weights();
    for(int j=0;j<3;++j){
        f[36+j]=std::tanh((m.score[j]-m.score[1])/3.);
        f[39+j]=w[j];
    }
    f[42]=m.trust();
    f[43]=m.change;
    f[44]=std::tanh(m.age()/80.);
    f[45]=std::tanh(m.gain/8.);
    f[46]=a[12+1];
    f[47]=a[14+1];
    return f;
}
inline std::array<Observation,2> parts(const Counter& r){
    Observation pre,post(r);
    pre.x[0]=post.x[0];
    post.x[0]={};
    return {pre,post};
}
// Probability of the observed sequence for each clock, evaluated using
// only the counters just before it. Separate labels for the two phases.
inline Weights likelihoods(const Memory& m,const Counter& r){
    Weights p{};
    auto o=parts(r);
    for(int h=0;h<2;++h)for(int j=0;j<3;++j)
        p[h][j]=m.traces[j].evidence.predict(o[h]);
    return p;
}
inline Counter blend(const Memory& m,const Weights& w){
    Counter z;
    for(int h=0;h<2;++h){
        double mass=0;
        for(int j=0;j<3;++j){
            const auto& v=m.traces[j].total.xy;
            require(std::isfinite(w[h][j])&&w[h][j]>=0&&w[h][j]<=1);
            mass+=w[h][j];
            const double k=w[h][j]*std::min(1.,41./std::max(1.,v[0]));
            for(int i=h*12;i<(h+1)*12;++i)z.xy[i]+=v[i]*k;
        }
        require(std::abs(mass-1.)<1.e-6);
    }
    z.features();
    return z;
}
template<int I,int O> struct Layer {
    std::array<std::array<float,I>,O> matrix;
    std::array<float,O> bias;
    void read(std::istream& f){
        auto read=[&](auto& row){
            require(bool(f.read(reinterpret_cast<char*>(row.data()),sizeof(row))));
            for(float x:row)require(std::isfinite(x)&&std::abs(x)<32);
        };
        for(auto& row:matrix)read(row);
        read(bias);
    }
    std::array<float,O> operator()(const std::array<float,I>& x,bool activate=true)const{
        auto z=bias;
        for(int i=0;i<O;++i){
            for(int j=0;j<I;++j)z[i]+=matrix[i][j]*x[j];
            if(activate)z[i]=std::tanh(z[i]);
        }
        return z;
    }
};
struct Gate {
    Layer<48,32> first;
    Layer<32,16> hidden;
    Layer<16,6> last;
    explicit Gate(const std::string& path){
        std::ifstream f(path,std::ios::binary);
        std::array<uint32_t,6> header{};
        require(bool(f.read(reinterpret_cast<char*>(header.data()),sizeof(header)))&&
            header==std::array<uint32_t,6>{0x314d5057,1,48,32,16,6});
        first.read(f);hidden.read(f);last.read(f);
        require(f.peek()==EOF);
    }
    Weights operator()(const Features& f)const{
        auto logits=last(hidden(first(f)),false);
        Weights w{};
        for(int h=0;h<2;++h){
            const auto a=logits.begin()+3*h;
            const double peak=*std::max_element(a,a+3);
            double total=0;
            for(int j=0;j<3;++j)total+=(w[h][j]=std::exp(a[j]-peak));
            for(auto& v:w[h])v=.06/3+.94*v/total;
        }
        return w;
    }
};
} // namespace wpk2::recall
