#!/usr/bin/env bash
# Build and verify the compact graph without touching the original model.
set -euo pipefail
cd "$(dirname "$0")/.."

python_bin=${PYTHON:-python3.12}
if ! command -v "$python_bin" >/dev/null || ! "$python_bin" -c 'import sys; sys.exit(sys.version_info[:2] != (3,12))'; then
    echo "Python 3.12 is required. Set PYTHON to its executable path." >&2
    exit 1
fi

graph=.local/graph/bin/python
if [ ! -x "$graph" ]; then
    "$python_bin" -m venv .local/graph
fi
"$graph" -c 'import sys; sys.exit(0 if sys.version_info[:2] == (3,12) else "Expected Python 3.12 in .local/graph")'
# Pin the graph writer and all wheel dependencies used in the parity check.
requirements=(
    onnx==1.24.0 onnxruntime==1.32.0 numpy==2.5.5
    flatbuffers==26.12.11 ml_dtypes==0.7.0 packaging==26.4 protobuf==7.37.1
)
"$graph" -m pip install --disable-pip-version-check --only-binary=:all: "${requirements[@]}"
"$graph" tools/setup_model.py
make build/river_test

model_dir=.local/models
work=$(mktemp -d "$model_dir/.compact.XXXXXXXX")
trap 'rm -f "$work/river-compact.onnx"; rmdir "$work"' EXIT
candidate="$work/river-compact.onnx"
"$graph" tools/compact_onnx.py --output "$candidate"
"$graph" - "$candidate" <<'PY'
from hashlib import sha256
from pathlib import Path
import sys
expected = "a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf"
if sha256(Path(sys.argv[1]).read_bytes()).hexdigest() != expected:
    sys.exit("Unexpected compact model SHA-256. Keeping installed policy unchanged.")
PY
"$graph" tests/verify_onnx.py build/river_test "$candidate" --all --reference "$model_dir/river.onnx"
mv -f "$candidate" "$model_dir/river-compact.onnx"
echo "Installed verified $model_dir/river-compact.onnx"
