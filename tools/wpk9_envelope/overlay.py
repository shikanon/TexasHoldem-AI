"""Add a second risk test at the end of a frozen local plan.
No edits to the workers or executable paths used in eligibility matches.
"""
from hashlib import sha256
from pathlib import Path

base = Path(__file__).resolve().parents[2]
src = (base / 'tools/wpk9_balance/worker.cpp').read_bytes()
if sha256(src).hexdigest() != '149be2865a6bb2312c6d3532bd7b1b7fcd5959b73daecfed2ec220f7d5cd3e55':
    raise ValueError('different river solver')
body = src.decode()
for old, new in [
    ('#include "wpk9_balance/plan.hpp"', '#include "wpk9_envelope/risk.hpp"'),
    ('const auto& game=plan.final_plan();',
     'auto risk=wpk2::envelope::protect(plan,std::getenv("WPK9_PROOF")!=nullptr,adapted.get(),root,path);\n'
     '                const auto& game=plan.final_plan();'),
    ('{"hands",size}', '{"hands",size},{"envelope",std::move(risk)}')
]:
    if body.count(old) != 1:
        raise ValueError('unexpected source layout')
    body = body.replace(old, new)
(base / 'build/wpk2_envelope.cpp').write_text(body)

