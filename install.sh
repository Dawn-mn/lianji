#!/usr/bin/env bash
# 一起看 · 一键安装（Linux / macOS，裸机不用 Docker）
#
#   curl -fsSL https://raw.githubusercontent.com/Dawn-mn/lianji/main/install.sh | bash
#   或者：  bash install.sh
#
# 做的事：检查 Node 版本 → 装依赖 → 打印怎么启动。不动系统、不写 systemd（要的话看 README）。

set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
cd "$APP_DIR"

say() { printf '\033[1;36m[一起看]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[出错了]\033[0m %s\n' "$*" >&2; exit 1; }

# 1) Node 版本：项目要求 >= 18（用到了内置 fetch 和 AbortController）
if ! command -v node >/dev/null 2>&1; then
  cat <<'EOF'
没找到 Node.js。

装一下（任选一种）：
  · Ubuntu / Debian:  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
  · macOS (Homebrew): brew install node
  · 或者去 https://nodejs.org 下载 LTS 包

装完重新跑：bash install.sh
EOF
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  die "Node 版本太旧（现在是 $(node -v)），至少要 18。"
fi
say "Node $(node -v) ✓"

# 2) 依赖：只有 ws 一个生产依赖，装很快
say "装依赖…"
if [ -f package-lock.json ]; then
  npm ci --omit=dev --no-audit --no-fund
else
  npm install --omit=dev --no-audit --no-fund
fi

# 3) 目录：运行时数据
mkdir -p data cache/audio

# 4) 结束语
PORT="${PORT:-8080}"
cat <<EOF

装好了。启动：

  cd "$APP_DIR" && node server.js

然后浏览器打开：  http://127.0.0.1:$PORT/

两个人在同一个局域网：用「叫 TA 进来」（墙上电话）弹出的那条 http://<你的内网IP>:$PORT/ 链接。
想让陌生人/异地能连：需要公网入口 + HTTPS（麦克风只在 https 或 localhost 下可用），见 README 第十一节。

想开机自启（Linux）：用 README 里给的 systemd 模板。
EOF
