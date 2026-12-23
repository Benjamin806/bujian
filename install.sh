#!/bin/zsh
# 只安装和编译，不登录账号、不连接设备。
set -euo pipefail
cd "${0:A:h}"
[[ "$(uname -s)" == Darwin ]] || { echo '步间需要 macOS'; exit 1; }
for tool in node pnpm uv swiftc; do
  command -v "$tool" >/dev/null || { echo "找不到 $tool，请先按 README 安装依赖"; exit 1; }
done
xcrun --find swiftc >/dev/null
node -e 'if (+process.versions.node.split(".")[0] < 24) process.exit(1)' || { echo '需要 Node.js 24 或更高版本'; exit 1; }
uv venv --allow-existing --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements.txt
pnpm install --frozen-lockfile --ignore-scripts
tmp=$(mktemp .xref.XXXXXXXX)
trap 'rm -f "$tmp"' EXIT
curl --proto '=https' --proto-redir '=https' -fsSL --max-time 60 --retry 2 \
  https://raw.githubusercontent.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor/c4db715dace9806e905153c2977608873e8ab7c9/token_extractor.py -o "$tmp"
.venv/bin/python -I - "$tmp" <<'PY'
import hashlib, pathlib, sys
data = pathlib.Path(sys.argv[1]).read_bytes()
if hashlib.sha256(data).hexdigest() != "e4eb8220df0f68c945c21cde5dbc5a0a276e7a035857b568d9423788ef192a30":
    sys.exit("扫码组件校验失败，未安装。")
PY
mv "$tmp" xref.py
pnpm build
echo '已生成步间.app。首次使用请在本目录运行 zsh 重新授权.command 配对。'
