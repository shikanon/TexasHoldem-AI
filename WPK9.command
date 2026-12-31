#!/bin/zsh
# Open only a local simulation. No external account or service is used.
set -e
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(+process.versions.node.split(".")[0]<24?1:0)'; then
    printf '%s\n' '请先安装 Node.js 24，再打开本机练习。'
    exit 1
fi
if [[ ! -x build/wpk2e || ! -x build/wpk2_referee || ! -x build/wpk2_public || ! -x build/wpk2_combined ||
      ! -x build/wpk2_fusion || ! -x build/wpk2_balance || ! -x build/wpk2_memory || ! -x build/wpk2_adaptive || ! -x build/wpk2_hybrid || ! -x build/wpk2_recalibrated || ! -x build/wpk2_offline ||
      ! -x build/wpk2_context || ! -r tools/wpk9_context/fit.json ||
      ! -x build/wpk2_guard4 || ! -r tools/wpk9_guard/guard.json ||
      ! -x build/wpk2_focus || ! -r tools/wpk9_response/model.json || ! -r tools/wpk9_focus/model.json ||
      ! -r tools/wpk9_selective/model.json || ! -r tools/wpk9_selective/layers.mjs ||
      ( -f versions/wpk9-v2/pool/selected.json && ( ! -x build/wpk2_retry_fusion || ! -x build/wpk2_recall || ! -x build/wpk2_envelope ) ) ]]; then
    printf '%s\n' '缺少可运行的本机引擎。请解压完整包，或在源码目录运行 make wpk2-play。'
    exit 1
fi
# Let macOS perform its first launch checks before the 250 ms history
# deadline. EOF creates no observations and the process exits immediately.
./build/wpk2_memory </dev/null
if [[ "$1" == "--check" ]]; then
    exec node tools/wpk9_play/server.mjs --check
fi
exec node tools/wpk9_play/server.mjs --open
