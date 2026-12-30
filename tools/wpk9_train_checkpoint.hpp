#pragma once
#include "multi/refinement.hpp"
#include <bit>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <unistd.h>

namespace checkpoint {
using multi::fine::Key;
using multi::fine::Checksum;

// Save privately next to the destination. Publication never replaces an
// existing file, even if another trainer races us for the same output path.
class Output {
    std::string path, temp;
    std::FILE* file=nullptr;
public:
    explicit Output(const std::string& name):path(name),temp(name+".tmp.XXXXXX") {
        auto parent=std::filesystem::path(name).parent_path();
        if (!parent.empty()) std::filesystem::create_directories(parent);
        int fd=mkstemp(temp.data());
        if (fd<0) throw std::runtime_error("cannot create temporary file");
        file=fdopen(fd,"wb");
        if (!file) {
            close(fd);
            std::remove(temp.c_str());
            throw std::runtime_error("cannot write temporary file");
        }
    }
    Output(const Output&)=delete;
    ~Output() {
        if (file) std::fclose(file);
        std::remove(temp.c_str());
    }
    void write(const void* p,std::size_t length) {
        if (std::fwrite(p,1,length,file)!=length) throw std::runtime_error("incomplete training output");
    }
    void publish() {
        const int error=std::fclose(file);
        file=nullptr;
        if (error) throw std::runtime_error("cannot close training output");
        std::filesystem::create_hard_link(temp,path);
    }
};

// Local little-endian v1 stores exact IEEE double bits and the library's
// mt19937_64 state. Bump magic on a training/schedule change. The checksum
// also binds the compiled coarse strategy, class priors, seed and curriculum.
static_assert(std::endian::native==std::endian::little && sizeof(double)==sizeof(Key));
constexpr Key magic=0x57504b3954524e31ULL;
using Saved=std::array<Key,10>; // key, visits, 4 cumulative regrets, 4 reach sums
struct Integrity {
    Checksum checksum{0,0};
    Integrity() {
        for (const auto& priors:multi::equity_ppm) for (auto value:priors) checksum.add(value);
    }
    void add(std::string_view text) {
        for (auto c:text) checksum.add(static_cast<unsigned char>(c));
    }
};

struct Writer:Integrity {
    Output out;
    void word(Key n) {
        checksum.add(n);
        out.write(&n,sizeof(n));
    }
    Writer(const std::string& path,unsigned seed,unsigned deals,unsigned opening):out(path) {
        word(magic);
        word(seed);
        word(deals);
        word(opening);
    }
    template<class Train> void panel(const Train& t) {
        word(t.panel);
        std::ostringstream stream;
        stream<<t.rng;
        const auto state=stream.str();
        word(state.size());
        add(state);
        out.write(state.data(),state.size());
        std::vector<Saved> records;
        records.reserve(t.rows.size());
        for (const auto& [key,row]:t.rows) {
            Saved saved{key,row.n};
            for (int i=0;i<4;++i) {
                saved[2+i]=std::bit_cast<Key>(row.regret[i]);
                saved[6+i]=std::bit_cast<Key>(row.sum[i]);
            }
            records.push_back(saved);
        }
        std::sort(records.begin(),records.end());
        word(records.size());
        for (const auto& record:records) for (auto n:record) checksum.add(n);
        out.write(records.data(),sizeof(Saved)*records.size());
    }
    void finish() {
        out.write(&checksum.value,sizeof(Key));
        out.publish();
    }
};

struct Reader:Integrity {
    std::ifstream in;
    unsigned seed, deals, opening;
    static void require(bool ok) {
        if (!ok) throw std::invalid_argument("damaged or incompatible WPK9 training checkpoint");
    }
    void read(void* p,std::size_t length) {
        require(bool(in.read(static_cast<char*>(p),length)));
    }
    Key word() {
        Key n;
        read(&n,sizeof(n));
        checksum.add(n);
        return n;
    }
    unsigned arg() {
        auto n=word();
        require(n<=std::numeric_limits<unsigned>::max());
        return unsigned(n);
    }
    explicit Reader(const std::string& path):in(path,std::ios::binary) {
        require(in && word()==magic);
        seed=arg();
        deals=arg();
        opening=arg();
        require(deals>=4096 && (!opening || (opening>=12 && opening<=127)));
    }
    template<class Train> void panel(Train& t) {
        require(word()==unsigned(t.panel));
        const auto len=word();
        require(len>0 && len<=32768);
        std::string state(len,' ');
        read(state.data(),state.size());
        add(state);
        std::istringstream stream(state);
        require(bool(stream>>t.rng));
        const auto count=word();
        require(count>0 && count<=Key(deals)*8);
        Key previous=0;
        for (Key j=0;j<count;++j) {
            Saved record;
            read(record.data(),sizeof(record));
            for (auto n:record) checksum.add(n);
            const auto code=record[0];
            require(code>previous && code<multi::fine::limit && record[1]>0 && record[1]<=deals);
            previous=code;
            auto& row=t.rows[code];
            row.n=unsigned(record[1]);
            for (int i=0;i<4;++i) {
                row.regret[i]=std::bit_cast<double>(record[2+i]);
                row.sum[i]=std::bit_cast<double>(record[6+i]);
                require(std::isfinite(row.sum[i]) && row.sum[i]>=0 && std::isfinite(row.regret[i]));
            }
        }
    }
    void finish() {
        Key expected;
        read(&expected,sizeof(expected));
        require(expected==checksum.value && in.peek()==std::char_traits<char>::eof());
    }
};
} // namespace checkpoint
