#pragma once
#include "wpk9_v2/network.hpp"
#include <sstream>

namespace wpk2::look {
// A single immutable artifact for both models and the complete refinement
// schedule. No path lookup, conditional network service or hidden defaults.
struct Schedule {
    float pre,post,closing,field,tempering,uncertainty,risk,temperature;
    float samples,opponents,pre_min,post_min,pre_raises,gate,prior_samples,offgrid;
    void check()const{
        const auto valid=[](float f,float a,float b){return f>=a&&f<=b;};
        const auto count=[&](float f,int a,int b){return valid(f,a,b)&&std::floor(f)==f;};
        if(!valid(pre,0,1)||!valid(post,0,1)||!valid(closing,0,1)||!valid(field,0,1)||
           !valid(tempering,.25f,1.5f)||!valid(uncertainty,0,4)||!valid(risk,0,1)||
           !valid(temperature,.001f,.15f)||!count(samples,16,100000)||!count(opponents,1,8)||
           !count(pre_min,0,10000)||!count(post_min,0,10000)||!count(pre_raises,0,15)||
           !valid(gate,0,5)||!count(prior_samples,0,10000)||!valid(offgrid,0,1))
            throw std::runtime_error("invalid WPK2R schedule");
    }
};
static_assert(sizeof(Schedule)==64);

struct Bundle {
    struct Parts{
        Schedule schedule;
        uint64_t digest;
        std::string value,likelihood;
    };
    Schedule opt;
    uint64_t digest;
    Model value,likelihood;
    static Parts load(const std::string& path) {
        Parts out{};
        std::ifstream f(path,std::ios::binary);
        std::array<uint32_t,4> h{};
        if(!f.read(reinterpret_cast<char*>(h.data()),16)||h[0]!=0x524b5057||h[1]!=1||
           !h[2]||h[2]>1300000||!h[3]||h[3]>1300000)throw std::runtime_error("invalid WPK2R header");
        std::string payload(64+h[2]+h[3],'\0');
        if(!f.read(payload.data(),payload.size())||!f.read(reinterpret_cast<char*>(&out.digest),8)||
           f.peek()!=EOF||Model::checksum(reinterpret_cast<const unsigned char*>(payload.data()),payload.size())!=out.digest)
            throw std::runtime_error("bad WPK2R checksum");
        std::memcpy(&out.schedule,payload.data(),64);
        out.schedule.check();
        out.value=payload.substr(64,h[2]);
        out.likelihood=payload.substr(64+h[2]);
        return out;
    }
    explicit Bundle(Parts payload):opt(payload.schedule),digest(payload.digest),
        value(std::istringstream(std::move(payload.value))),likelihood(std::istringstream(std::move(payload.likelihood))){
        opt.check();
        if(!value.calibrated||likelihood.nets.size()!=1||likelihood.calibrated)
            throw std::runtime_error("expected calibrated value and one likelihood network");
    }
    explicit Bundle(const std::string& path):Bundle(load(path)){}
};
} // namespace wpk2::look
