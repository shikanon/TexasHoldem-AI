#!/usr/bin/env python3
"""Install pinned River v3 weights and CPU ONNX Runtime 1.30.0 into .local/.

Uses only the Python standard library. The PyPI wheels provide a standalone
C/C++ shared library, so their Python ABI is unrelated to the host interpreter.
Existing files with matching SHA-256 are reused, including when offline.
"""
import argparse
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import platform
import tempfile
import time
import urllib.request
import zipfile

LOCAL = Path(__file__).resolve().parents[1] / ".local"
RUNTIME = LOCAL / "onnx"
MODEL_SHA = "6477e8e723ae38543c3f6135b77e55a8742da15f7e855ba187c792bb7ca98ad5"
MODEL_URL = ("https://huggingface.co/christianengel/river-hunl-rnad-v3/resolve/"
             "ccbcf991fed64d8834e969f38b323660f5677890/onnx/rnad_v3_45b.onnx")
RIVER = "https://raw.githubusercontent.com/protortyp/river/0d437f1091c087328f553349cbe6e2cf7a0d6eee/"
ORT = "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.30.0/"
HEADERS = {
    "onnxruntime_c_api.h": "e035e30c27e74c8c00e0f483e576e12b4067d17f12e9237fd6eff8b346c9b381",
    "onnxruntime_cxx_api.h": "a738d39d35473e6986f7f4e444c49e5c17add5cc4e62a7f20c1200d7688a7db0",
    "onnxruntime_cxx_inline.h": "05f5c93a6b10f9e364b694749ff708c3e2a4dd3300af2a7ce20e57fc7b14cda4",
    "onnxruntime_ep_c_api.h": "e6c986c9e98583f8113b2c6bc3864814883b806d501cf24da4d239c45753e235",
    "onnxruntime_float16.h": "88b242845d25981633a0bbd1c148e273cf8bfb016ea3f57c4af41a06530f72b0",
    "onnxruntime_error_code.h": "5ce3b054e798eced8d14f5b86e98692fd33470463f96194ce0700a2d53dd8721",
}
# PyPI URL under /packages, wheel hash and extracted CPU library hash.
PACKAGES = {
    ("Darwin", "arm64"): (
        "31/6f/48169f2e62b405bff5053cbd1d73fb5ce41ef7ecd13bb3bfcc191e689b8a/"
        "onnxruntime-1.30.0-cp312-cp312-macosx_14_0_arm64.whl",
        "001ed726c9bd5e2bc92faade7d37d889e9606a350b7d5529f0227df2e3bb57fd",
        "b46713ea6a25a5227541c21001f6422c1ccdeaecc369aa026a61b752520325c3",
    ),
    ("Linux", "x86_64"): (
        "34/35/e7f862dbacbc99fadd9b14a614e49c99bf0f35fd9927a82f096e3de33531/"
        "onnxruntime-1.30.0-cp312-cp312-manylinux_2_28_x86_64.whl",
        "fa688e7891a6aa206636fe7372e27ee75fd17713289f6b4fc7b190e0a7de9328",
        "c902c70b3003c0e99fada202f37478c515ae9bba7944c2b2abd0017bae0c82ed",
    ),
    ("Linux", "aarch64"): (
        "16/bd/cbc5b8f91963689fdd622f463508c01d0aa95d3f944747b1e0b1eb2160b8/"
        "onnxruntime-1.30.0-cp312-cp312-manylinux_2_28_aarch64.whl",
        "6c32a000d5139a38ba9349030b0032e3331acb559d596b22738d9d2b343a2b83",
        "8a218e1e446880131115c368ec7005969a5022af9a15a26173de648fef0b7789",
    ),
}


def fetch(url):
    print("Fetching", url, flush=True)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return response.read()
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def install(path, digest, read):
    if path.is_file() and sha256(path.read_bytes()).hexdigest() == digest:
        return
    data = read()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"SHA-256 mismatch for {path.name}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        out = Path(tmp) / path.name
        out.write_bytes(data)
        out.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, help="use a local copy of rnad_v3_45b.onnx")
    parser.add_argument("--runtime", type=Path, help="use a local 1.30.0 CPU shared library from PyPI")
    args = parser.parse_args()
    target = platform.system(), platform.machine()
    if target not in PACKAGES:
        parser.error("supported hosts: Apple Silicon macOS 14+, glibc 2.28+ Linux x86_64/aarch64")
    wheel, wheel_hash, lib_hash = PACKAGES[target]
    mac = target[0] == "Darwin"
    member = "libonnxruntime.1.30.0.dylib" if mac else "libonnxruntime.so.1.30.0"
    lib = RUNTIME / "lib" / ("libonnxruntime.1.dylib" if mac else "libonnxruntime.so.1")

    def read_runtime():
        if args.runtime:
            return args.runtime.read_bytes()
        data = fetch("https://files.pythonhosted.org/packages/" + wheel)
        if sha256(data).hexdigest() != wheel_hash:
            raise ValueError("ONNX Runtime wheel SHA-256 mismatch")
        with zipfile.ZipFile(BytesIO(data)) as archive:
            return archive.read("onnxruntime/capi/" + member)

    install(LOCAL / "models/river.onnx", MODEL_SHA,
            lambda: args.model.read_bytes() if args.model else fetch(MODEL_URL))
    install(LOCAL / "models/LICENSE", "7c4afc00e5b6cb8a52589a1624b0a3551078db817d276bd8966e10530084d275",
            lambda: fetch(RIVER + "LICENSE"))
    install(RUNTIME / "LICENSE", "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c",
            lambda: fetch(ORT + "LICENSE"))
    for header, digest in HEADERS.items():
        install(RUNTIME / "include" / header, digest,
                lambda: fetch(ORT + "include/onnxruntime/core/session/" + header))
    install(lib, lib_hash, read_runtime)
    link = lib.parent / ("libonnxruntime.dylib" if mac else "libonnxruntime.so")
    if link.is_symlink() and link.resolve() != lib.resolve():
        link.unlink()
    if not link.is_symlink():
        link.symlink_to(lib.name)
    print("Verified River v3 and ONNX Runtime 1.30.0 in", LOCAL)


if __name__ == "__main__":
    main()
