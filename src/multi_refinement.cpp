#include "multi/refinement.hpp"
#include <fstream>
#include <limits>

namespace multi::fine {
Model Model::load(const std::string& filename) {
    std::ifstream in(filename);
    if (!in) throw std::invalid_argument("cannot open WPK9_PREFLOP_FILE");
    const auto doc=hu::Json::parse(in);
    auto require=[](bool ok) {
        if (!ok) throw std::invalid_argument("malformed or incompatible WPK9_PREFLOP_FILE");
    };
    auto number=[&](const hu::Json& n) {
        require(n.is_number_unsigned() && n<=std::numeric_limits<unsigned>::max());
        return n.get<unsigned>();
    };
    const auto& panels=doc.at("panels");
    require(doc.is_object() && doc.size()==5 && doc.at("format")==format &&
            panels.is_array() && panels.size()==6);
    Model out;
    out.deals=number(doc.at("deals_per_panel"));
    out.seed=number(doc.at("seed"));
    require(out.deals>0);
    Checksum checksum(out.seed,out.deals);
    for (int i=0;i<6;++i) {
        const auto& panel=panels.at(i);
        const auto& rows=panel.at("rows");
        require(panel.size()==2 && number(panel.at("panel"))==unsigned(i) &&
                rows.is_array() && !rows.empty());
        auto& table=out.tables[i];
        table.reserve(rows.size());
        checksum.add(i);
        Key previous=0;
        for (const auto& row:rows) {
            require(row.is_array() && row.size()==5);
            for (const auto& v:row) require(v.is_number_unsigned());
            const auto packed=row.get<Packed>();
            const auto [code,n,a,b,c]=packed;
            require(code>previous && code<limit && n>=min_support && n<=out.deals &&
                    a<=b && b<=c && c<=65535);
            previous=code;
            for (auto v:packed) checksum.add(v);
            table[code]={unsigned(n),{a/65535.,(b-a)/65535.,(c-b)/65535.,(65535-c)/65535.}};
        }
    }
    out.version=checksum.str();
    require(doc.at("checksum")==out.version);
    return out;
}
} // namespace multi::fine
