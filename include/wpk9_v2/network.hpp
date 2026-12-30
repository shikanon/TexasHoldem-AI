#pragma once
#include "wpk9_v2/state.hpp"
#include <cstdint>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

namespace wpk2 {
// Stored in input-major order so each multiply-add works across outputs.
template<size_t In,size_t Out> struct Layer {
    std::array<float,Out> bias;
    std::array<std::array<float,Out>,In> mat;
    std::array<float,Out> operator()(const std::array<float,In>& v) const {
        auto y=bias;
        for(size_t i=0;i<In;++i)if(v[i]!=0)
            for(size_t j=0;j<Out;++j)y[j]+=v[i]*mat[i][j];
        if constexpr (Out!=16)for(auto& t:y)t=std::max(t,0.f);
        return y;
    }
};
struct Network {
    Layer<inputs,96> a;
    Layer<96,64> b;
    Layer<64,32> c;
    Layer<32,16> d;
    Scores eval(const Vector& x)const{return d(c(b(a(x))));}
};
static_assert(sizeof(Network)==4*((112+1)*96+97*64+65*32+33*16));
struct Tuning {
    float risk=.02f,prior=.01f,temperature=.014f,pressure=.0f;
};
struct Control {
    float opening=.5f,facing=.62f,width=1,enter=0,raise=0,large=0;
    float defend=0,post=0,post_size=0,post_risk=.02f,post_temp=.014f,confidence=1;
};
static_assert(sizeof(Control)==12*sizeof(float));
struct Model {
    std::vector<Network> nets;
    uint64_t digest=0;
    Tuning tuning{};
    Control control{};
    bool calibrated=false;
    unsigned split=0;
    static uint64_t checksum(const unsigned char* p,size_t n){
        uint64_t x=14695981039346656037ull;
        for(size_t i=0;i<n;++i)x=(x^p[i])*1099511628211ull;
        return x;
    }
    explicit Model(const std::string& path):Model(std::ifstream(path,std::ios::binary)){}
    explicit Model(std::istream&& f) {
        static_assert(std::endian::native==std::endian::little);
        std::array<uint32_t,4> h{};
        if(!f.read(reinterpret_cast<char*>(h.data()),sizeof(h))||
            h[0]!=0x324b5057||h[1]<1||h[1]>3||!h[2]||h[2]>16||h[3]!=sizeof(Network))
            throw std::runtime_error("bad WPK2 header");
        calibrated=h[1]>=2;
        const size_t extra=sizeof(Tuning)+(calibrated?sizeof(Control):0)+(h[1]==3?sizeof(float):0);
        const size_t n=sizeof(Network)*h[2]+extra;
        std::vector<float> buf(n/4);
        if(!f.read(reinterpret_cast<char*>(buf.data()),n)||!f.read(reinterpret_cast<char*>(&digest),8)||
            f.peek()!=EOF||checksum(reinterpret_cast<const unsigned char*>(buf.data()),n)!=digest)
            throw std::runtime_error("bad WPK2 weights or checksum");
        for(auto x:buf)if(!std::isfinite(x)||std::abs(x)>1000)throw std::runtime_error("bad WPK2 coefficient");
        tuning={buf[0],buf[1],buf[2],buf[3]};
        if(tuning.risk<0||tuning.prior<0||tuning.risk>1||tuning.prior>1||std::abs(tuning.pressure)>1||
           tuning.temperature<0||tuning.temperature>.3)throw std::runtime_error("bad WPK2 tuning");
        if(calibrated){
            std::memcpy(&control,buf.data()+4,sizeof(Control));
            if(control.opening<0||control.opening>1||control.facing<0||control.facing>1||
               control.width<.1f||control.width>5||control.post_temp<0||control.post_temp>.3f||
               control.confidence<0||control.confidence>2)throw std::runtime_error("bad WPK2 control");
        }
        if(h[1]==3){
            if(buf[16]<1||buf[16]>=h[2]||buf[16]!=std::floor(buf[16]))
                throw std::runtime_error("bad WPK2 street split");
            split=unsigned(buf[16]);
        }
        nets.resize(h[2]);
        std::memcpy(nets.data(),buf.data()+extra/4,n-extra);
    }
    Scores eval(const Vector& x)const{
        Scores y{};
        const size_t first=x[32]?0:split;
        const size_t last=x[32]&&split?split:nets.size();
        for(size_t i=first;i<last;++i){
            auto v=nets[i].eval(x);
            for(int j=0;j<16;++j)y[j]+=v[j];
        }
        for(float& v:y)v/=(last-first);
        return y;
    }
};

inline int choose(const Probs& p,double u) {
    int last=-1;
    for(int i=0;i<=fold;++i)if(p[i]>0){
        last=i;u-=p[i];if(u<0)return i;
    }
    if(last<0)throw std::logic_error("empty WPK2 policy");
    return last;
}
inline Probs utility(const Scores& y,const Menu& m,Tuning t) {
    Probs v{};
    for(int k=0;k<actions;++k)if(m.ok[k]){
        // Head 0 estimates incremental EV relative to folding, head 1
        // estimates paired differences from check/call with common cards.
        float q=k?.45f*y[k]+.55f*(y[0]+y[5+k]):y[0];
        const float price=k?float(m.move[k].to-m.price)/m.pot:0.f;
        q-=t.risk*std::max(0.f,y[10+k]);
        q-=t.prior*price;
        q+=k?t.pressure:0.f;
        v[k]=q;
    }
    return v;
}
inline Probs distribution(const Menu& m,Probs v,float temperature) {
    int best=-1;
    for(int i=0;i<=fold;++i)if(m.ok[i]&&(best<0||v[i]>v[best]))best=i;
    Probs prob{};
    if(temperature<=1e-7f){prob[best]=1;return prob;}
    float n=0;
    for(int i=0;i<=fold;++i)if(m.ok[i]){
        prob[i]=std::exp((v[i]-v[best])/temperature);
        n+=prob[i];
    }
    for(float& z:prob)z/=n;
    return prob;
}
} // namespace wpk2
