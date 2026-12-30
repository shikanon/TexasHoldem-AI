#pragma once
#include "wpk9_table/context.hpp"

namespace wpk2::table {
template<int M,int N> struct Layer {
    std::array<float,N> bias;
    std::array<std::array<float,N>,M> w;
    std::array<float,N> operator()(const std::array<float,M>& x,bool relu=true)const{
        auto y=bias;
        for(int i=0;i<M;++i)
            for(int j=0;j<N;++j)y[j]+=x[i]*w[i][j];
        if(relu)for(auto& v:y)v=std::max(0.f,v);
        return y;
    }
    void check()const{
        auto inspect=[](const auto& row){
            for(auto v:row)if(!std::isfinite(v)||std::abs(v)>100)
                throw std::runtime_error("nonfinite parameters");
        };
        inspect(bias);
        for(auto& row:w)inspect(row);
    }
};
using Prediction=std::array<float,32>;
struct Network {
    Layer<20,16> first;
    Layer<16,16> second;
    Layer<160,128> body;
    Layer<128,96> third;
    Layer<96,64> fourth;
    Layer<64,32> head;
    Prediction eval(const Input& x)const{
        std::array<float,160> h{};
        std::copy(x.state.begin(),x.state.end(),h.begin());
        for(auto& v:x.seats)if(v[19]||v[18]){
            auto z=second(first(v));
            for(int k=0;k<16;++k){
                if(v[19]){
                    h[112+k]+=.125f*z[k];
                    h[128+k]=std::max(h[128+k],z[k]);
                }
                if(v[18])h[144+k]+=z[k];
            }
        }
        return head(fourth(third(body(h))),false);
    }
    void check()const{
        first.check();second.check();body.check();third.check();fourth.check();head.check();
    }
};
constexpr int width=16*21+16*17+128*161+96*129+64*97+32*65;
static_assert(sizeof(Network)==4*width);
using Predictions=std::array<Prediction,3>;
struct Ensemble {
    std::array<Network,3> members;
    explicit Ensemble(const std::string& source) {
        std::ifstream f(source,std::ios::binary);
        std::array<uint32_t,4> header;
        uint64_t v;
        if(!f.read(reinterpret_cast<char*>(&header),16)||
           header!=std::array<uint32_t,4>{0x31544257,1,3,width}||
           !f.read(reinterpret_cast<char*>(&members),sizeof(members))||
           !f.read(reinterpret_cast<char*>(&v),8)||f.peek()!=EOF||
           Model::checksum(reinterpret_cast<const unsigned char*>(&members),sizeof(members))!=v)
            throw std::runtime_error("invalid public table network");
        for(const auto& member:members)member.check();
    }
    Predictions eval(const Input& x)const{
        return {members[0].eval(x),members[1].eval(x),members[2].eval(x)};
    }
};

struct Pricing {
    float risk,spread,temperature,prior;
    void check()const{
        if(!(risk>=0&&risk<=.5f&&spread>=0&&spread<=3.f&&temperature>=.005f&&
             temperature<=.1f&&prior>=0&&prior<=1))throw std::invalid_argument("bad table settings");
    }
};
struct Estimate {
    Probs gain{},down{},deviation{};
    explicit Estimate(const Predictions& y){
        for(int k=0;k<actions;++k){
            std::array<float,3> q;
            for(int j=0;j<3;++j){
                auto& z=y[j];
                q[j]=k?.45f*z[k]+.55f*(z[0]+z[5+k]):z[k];
                gain[k]+=q[j]/3;
                down[k]+=std::max(0.f,z[10+k])/3;
            }
            for(int j=0;j<3;++j)deviation[k]+=(q[j]-gain[k])*(q[j]-gain[k])*.5f;
            deviation[k]=std::sqrt(deviation[k]);
        }
    }
    Probs mix(const Probs& base,const std::array<bool,6>& ok,const Pricing& p)const {
        Probs z{};
        float best=-std::numeric_limits<float>::infinity();
        for(int k=0;k<=fold;++k)if(ok[k]){
            z[k]=(gain[k]-p.risk*down[k]-p.spread*deviation[k])/p.temperature+
                p.prior*std::log(.007f+base[k]);
            best=std::max(best,z[k]);
        }
        float total=0;
        for(int k=0;k<=fold;++k)if(ok[k]){
            z[k]=std::exp(z[k]-best);
            total+=z[k];
        }
        if(!(total>0))throw std::logic_error("invalid prediction");
        for(auto& v:z)v/=total;
        return z;
    }
};
} // namespace wpk2::table
